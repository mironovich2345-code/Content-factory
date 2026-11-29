import type { Env } from '../config/env.js';
import { BudgetGuard } from '../core/budget.js';
import { MissingConfigError } from '../core/errors.js';
import { httpJson } from '../core/http.js';
import type { Ledger } from '../core/ledger.js';
import { registerSecret } from '../core/redact.js';
import { actualOpenAiRub, estimateOpenAiRub } from './pricing.js';
import { type CheckResult, result } from './types.js';

/**
 * Адаптер OpenAI API (генерация сценариев).
 * Проверка ключа — бесплатный GET /v1/models. Любая генерация проходит BudgetGuard.
 * Повторы для POST выключены (retries=0), чтобы исключить двойное списание.
 */

export interface GenerateOptions {
  instructions: string;
  input: string;
  allowPaid: boolean;
  videoId?: string;
  /** JSON Schema для structured output (необязательно). */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
}

interface ResponsesApiResult {
  id: string;
  output_text?: string;
  output?: Array<{ type: string; content?: Array<{ type: string; text?: string }> }>;
  usage?: { input_tokens: number; output_tokens: number };
}

export class OpenAiAdapter {
  constructor(
    private readonly env: Env,
    private readonly ledger: Ledger,
    private readonly guard: BudgetGuard,
  ) {
    registerSecret(env.OPENAI_API_KEY);
  }

  private key(): string {
    if (!this.env.OPENAI_API_KEY) throw new MissingConfigError(['OPENAI_API_KEY']);
    return this.env.OPENAI_API_KEY;
  }

  async listModels(): Promise<string[]> {
    const res = await httpJson<{ data: Array<{ id: string }> }>({
      url: 'https://api.openai.com/v1/models',
      headers: { Authorization: `Bearer ${this.key()}` },
      timeoutMs: this.env.HTTP_TIMEOUT_MS,
      label: 'openai.models',
    });
    this.ledger.record({ provider: 'openai', operation: 'models.list', status: 'ok', paid: false, estimatedCostRub: 0 });
    return res.data.data.map((m) => m.id);
  }

  async generate(opts: GenerateOptions): Promise<{ text: string; costRub: number }> {
    const key = this.key();
    if (!this.env.OPENAI_MODEL) throw new MissingConfigError(['OPENAI_MODEL']);
    const maxOut = this.env.OPENAI_MAX_OUTPUT_TOKENS;
    const estimate = estimateOpenAiRub(this.env, opts.instructions + opts.input, maxOut);
    this.guard.authorize({
      provider: 'openai',
      operation: 'responses.create',
      estimatedCostRub: estimate,
      explicitApproval: opts.allowPaid,
      videoId: opts.videoId,
    });

    const body: Record<string, unknown> = {
      model: this.env.OPENAI_MODEL,
      instructions: opts.instructions,
      input: opts.input,
      max_output_tokens: maxOut,
      store: false,
    };
    if (opts.jsonSchema) {
      body.text = { format: { type: 'json_schema', name: opts.jsonSchema.name, schema: opts.jsonSchema.schema, strict: true } };
    }
    try {
      const res = await httpJson<ResponsesApiResult>({
        url: 'https://api.openai.com/v1/responses',
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body,
        timeoutMs: this.env.OPENAI_TIMEOUT_MS,
        retries: 0,
        label: 'openai.responses',
      });
      const usage = res.data.usage ?? { input_tokens: 0, output_tokens: 0 };
      const cost = actualOpenAiRub(this.env, usage.input_tokens, usage.output_tokens);
      this.ledger.record({
        provider: 'openai',
        operation: 'responses.create',
        status: 'ok',
        paid: true,
        units: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens },
        estimatedCostRub: Number.isFinite(cost) ? cost : estimate,
        videoId: opts.videoId,
      });
      return { text: extractText(res.data), costRub: cost };
    } catch (e) {
      // Фиксируем ошибку в журнале. Автоматического повтора нет — решение о повторе принимает владелец.
      this.ledger.record({
        provider: 'openai',
        operation: 'responses.create',
        status: 'error',
        paid: true,
        estimatedCostRub: 0,
        videoId: opts.videoId,
        note: (e as Error).message,
      });
      throw e;
    }
  }

  async check(): Promise<CheckResult> {
    const name = 'OpenAI API';
    if (!this.env.OPENAI_API_KEY) return result(name, 'NOT_CONFIGURED', 'offline', 'не задан OPENAI_API_KEY');
    try {
      const models = await this.listModels();
      const details = [`доступно моделей: ${models.length}`];
      let status: CheckResult['status'] = 'OK';
      if (!this.env.OPENAI_MODEL) {
        status = 'WARN';
        details.push('OPENAI_MODEL не задан — генерация невозможна');
      } else if (!models.includes(this.env.OPENAI_MODEL)) {
        status = 'WARN';
        details.push(`модель ${this.env.OPENAI_MODEL} не найдена в списке доступных`);
      } else details.push(`модель ${this.env.OPENAI_MODEL} доступна`);
      if (this.env.OPENAI_PRICE_INPUT_USD_PER_1M === undefined || this.env.USD_RUB_RATE === undefined) {
        status = 'WARN';
        details.push('тарифы/курс не заданы — BudgetGuard заблокирует генерацию');
      }
      return result(name, status, 'real', 'ключ принят (GET /v1/models, бесплатно)', details);
    } catch (e) {
      return result(name, 'FAIL', 'real', (e as Error).message);
    }
  }
}

function extractText(r: ResponsesApiResult): string {
  if (r.output_text) return r.output_text;
  return (r.output ?? [])
    .flatMap((o) => o.content ?? [])
    .filter((c) => c.type === 'output_text' && c.text)
    .map((c) => c.text)
    .join('');
}
