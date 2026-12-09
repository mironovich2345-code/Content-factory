import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Env } from '../config/env.js';
import { BudgetGuard } from '../core/budget.js';
import { stableHash } from '../core/cache.js';
import { CfError, MissingConfigError, OpenAiIncompleteError } from '../core/errors.js';
import { modelFor, modelProblem, type ModelTask, priceFor } from './openaiModels.js';
import { httpJson } from '../core/http.js';
import type { Ledger } from '../core/ledger.js';
import { registerSecret } from '../core/redact.js';
import { actualOpenAiRub, estimateAsrRub, estimateOpenAiRub, estimateVisionRub } from './pricing.js';
import { errorResult } from './diagnostics.js';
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
  /** Разрешить повторную оплату идентичного запроса. */
  allowDuplicate?: boolean;
  videoId?: string;
  /** JSON Schema для structured output (необязательно). */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  /** Лимит выходных токенов для этого запроса (по умолчанию OPENAI_MAX_OUTPUT_TOKENS). */
  maxOutputTokens?: number;
  /** Операция для журнала расходов. */
  operation?: string;
  /** Задача — определяет модель (OPENAI_MODEL_RESEARCH / _SCRIPTS / _QC). Переключения на другую модель нет. */
  task?: ModelTask;
  /**
   * CF-03.4: изображения (data URL JPEG) — кадры для визуальной проверки. Передаются как input_image (detail=low).
   * Поддержку изображений выбранной моделью подтверждает владелец (QC_VISION_CONFIRMED) до включения.
   */
  images?: string[];
}

export function estimateScriptRequestRub(env: Env, opts: Pick<GenerateOptions, 'instructions' | 'input' | 'maxOutputTokens' | 'jsonSchema'>): number {
  const text = opts.instructions + opts.input + (opts.jsonSchema ? JSON.stringify(opts.jsonSchema) : '');
  return estimateOpenAiRub(env, text, opts.maxOutputTokens ?? env.OPENAI_SCRIPT_MAX_OUTPUT_TOKENS, modelFor(env, 'scripts'));
}

interface ResponsesApiResult {
  id: string;
  model?: string;
  output_text?: string;
  output?: Array<{ type: string; content?: Array<{ type: string; text?: string }> }>;
  usage?: { input_tokens: number; output_tokens: number; output_tokens_details?: { reasoning_tokens?: number } };
  status?: string;
  incomplete_details?: { reason?: string };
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

  async generate(opts: GenerateOptions): Promise<{ text: string; costRub: number; model?: string; inputTokens?: number; outputTokens?: number; reasoningTokens?: number }> {
    const key = this.key();
    const model = modelFor(this.env, opts.task);
    const banned = modelProblem(model);
    if (banned) throw new CfError(`модель ${model}: ${banned}`, 'MODEL_DISALLOWED');
    const maxOut = opts.maxOutputTokens ?? this.env.OPENAI_MAX_OUTPUT_TOKENS;
    const images = opts.images ?? [];
    const estimate = opts.operation === 'library.generate' ? estimateScriptRequestRub(this.env, opts) : images.length ? estimateVisionRub(this.env, opts.instructions + opts.input + (opts.jsonSchema ? JSON.stringify(opts.jsonSchema) : ''), images.length, maxOut, model) : estimateOpenAiRub(this.env, opts.instructions + opts.input, maxOut, model);
    const body: Record<string, unknown> = {
      model,
      instructions: opts.instructions,
      input: images.length
        ? [{ role: 'user', content: [{ type: 'input_text', text: opts.input }, ...images.map((url) => ({ type: 'input_image', image_url: url, detail: 'low' }))] }]
        : opts.input,
      max_output_tokens: maxOut,
      store: false,
    };
    // CF-07.2: для QC — собственная настройка рассуждения (QC_REASONING_EFFORT), остальные операции используют глобальную
    const effort = opts.task === 'native' ? (this.env.CF09_REASONING_EFFORT ?? 'medium')
      : opts.task === 'native_aux' ? (this.env.CF09_AUX_REASONING_EFFORT ?? 'low')
      : opts.task === 'qc' && this.env.QC_REASONING_EFFORT ? this.env.QC_REASONING_EFFORT : this.env.OPENAI_REASONING_EFFORT;
    if (effort && !(opts.task === 'qc' && /^gpt-4\.1(?:-|$)/.test(model))) body.reasoning = { effort };
    if (opts.jsonSchema) {
      body.text = { format: { type: 'json_schema', name: opts.jsonSchema.name, schema: opts.jsonSchema.schema, strict: true } };
    }
    const reservation = await this.guard.reserve({
      provider: 'openai',
      operation: opts.operation ?? 'responses.create',
      estimatedCostRub: estimate,
      explicitApproval: opts.allowPaid,
      idempotencyKey: stableHash({ provider: 'openai', body }),
      allowDuplicate: opts.allowDuplicate,
      videoId: opts.videoId,
    });
    let res;
    try {
      res = await httpJson<ResponsesApiResult>({
        url: 'https://api.openai.com/v1/responses',
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body,
        timeoutMs: this.env.OPENAI_TIMEOUT_MS,
        retries: 0,
        redirect: 'error',
        label: 'openai.responses',
      });
    } catch (e) {
      // Таймаут/обрыв → «неопределённо» (сумма остаётся занятой); 4xx → резерв освобождается.
      // Автоматического повтора нет — решение о повторе принимает владелец.
      reservation.fail(e);
      throw e;
    }
    const usage = res.data.usage;
    const cost = usage ? actualOpenAiRub(this.env, usage.input_tokens, usage.output_tokens, model) : Number.NaN;
    const charged = reservation.settle(
      cost,
      usage ? {
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        ...(usage.output_tokens_details?.reasoning_tokens !== undefined ? { reasoning_tokens: usage.output_tokens_details.reasoning_tokens } : {}),
      } : undefined,
      `model ${model}; response ${res.data.id}`,
    );
    // Ответ, оборванный лимитом токенов, оплачен, но непригоден (JSON неполный) — сообщаем, а не разбираем.
    if (res.data.status === 'incomplete') {
      throw new OpenAiIncompleteError(`ответ OpenAI неполный (${res.data.incomplete_details?.reason ?? 'incomplete'}), оплачено ${charged.toFixed(4)} ₽`, charged, usage?.input_tokens, usage?.output_tokens, usage?.output_tokens_details?.reasoning_tokens, res.data.incomplete_details?.reason, maxOut);
    }
    return { text: extractText(res.data), costRub: charged, model: res.data.model ?? model, inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens, reasoningTokens: usage?.output_tokens_details?.reasoning_tokens };
  }

  /**
   * CF-03.4: распознавание речи (POST /v1/audio/transcriptions, verbose_json с таймкодами слов).
   * Модель — QC_ASR_MODEL, цена — QC_ASR_USD_PER_MIN за минуту; через BudgetGuard: резерв, журнал, защита от
   * повторной оплаты того же файла. Это транскрипция, а не оценка интонаций.
   */
  async transcribe(o: { file: string; seconds: number; language?: string; allowPaid: boolean; videoId?: string; idempotencyKey: string }): Promise<{ text: string; words: { word: string; start: number; end: number }[]; costRub: number; model: string }> {
    const key = this.key();
    const model = this.env.QC_ASR_MODEL;
    if (!model) throw new MissingConfigError(['QC_ASR_MODEL']);
    const estimate = estimateAsrRub(this.env, o.seconds);
    const reservation = await this.guard.reserve({ provider: 'openai', operation: 'audio.transcriptions', estimatedCostRub: estimate, explicitApproval: o.allowPaid, idempotencyKey: o.idempotencyKey, videoId: o.videoId });
    let data: { text: string; words?: { word: string; start: number; end: number }[] };
    try {
      const form = new FormData();
      form.append('model', model);
      form.append('language', o.language ?? 'ru');
      form.append('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'word');
      form.append('file', new Blob([readFileSync(o.file)], { type: 'audio/mpeg' }), path.basename(o.file));
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), this.env.OPENAI_TIMEOUT_MS);
      try {
        const res = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal: ctl.signal });
        const text = await res.text();
        if (!res.ok) throw new CfError(`openai.transcriptions HTTP ${res.status}: ${text.slice(0, 300)}`, 'OPENAI_HTTP');
        data = JSON.parse(text) as typeof data;
      } finally {
        clearTimeout(timer);
      }
    } catch (e) {
      reservation.fail(e);
      throw e;
    }
    const charged = reservation.settle(estimate, undefined, `model ${model}, ${Math.ceil(o.seconds)} с`);
    return { text: data.text, words: data.words ?? [], costRub: charged, model };
  }

  async check(): Promise<CheckResult> {
    const name = 'OpenAI API';
    if (!this.env.OPENAI_API_KEY) return result(name, 'NOT_CONFIGURED', 'offline', 'не задан OPENAI_API_KEY');
    try {
      const models = await this.listModels();
      const details = [`доступно моделей: ${models.length}`];
      let status: CheckResult['status'] = 'OK';
      const tasks = ['default', 'research', 'scripts', 'qc'] as const;
      for (const t of tasks) {
        const m = modelFor(this.env, t);
        const ban = modelProblem(m);
        const price = priceFor(this.env, m);
        if (ban) status = 'FAIL';
        else if (!models.includes(m) && status !== 'FAIL') status = 'WARN';
        details.push(`${t}: ${m} — ${ban ?? (models.includes(m) ? 'доступна' : 'НЕ найдена в списке моделей ключа')}; тариф ${price ? `$${price.inputUsdPer1M}/$${price.outputUsdPer1M} за 1M (${price.source})` : 'не задан'}`);
      }
      if (this.env.USD_RUB_RATE === undefined) {
        if (status !== 'FAIL') status = 'WARN';
        details.push('USD_RUB_RATE не задан — BudgetGuard заблокирует генерацию');
      }
      details.push(`reasoning.effort: ${this.env.OPENAI_REASONING_EFFORT ?? 'не передаётся'}; Structured Outputs (strict) подтверждается первым платным запросом`);
      return result(name, status, 'real', 'ключ принят (GET /v1/models, бесплатно)', details);
    } catch (e) {
      return errorResult(name, 'openai', e);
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
