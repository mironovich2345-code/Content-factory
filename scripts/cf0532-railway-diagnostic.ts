import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { estimateScriptRequestRub, OpenAiAdapter } from '../src/adapters/openai.js';
import { modelFor, priceFor } from '../src/adapters/openaiModels.js';
import { reviewAutopilotPlan, scriptDirective } from '../src/autopilot/scriptAcceptance.js';
import { emptyStrategy, type KbTopic } from '../src/autopilot/types.js';
import type { BotState } from '../src/bot/types.js';
import { parseEnv } from '../src/config/env.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { OpenAiIncompleteError } from '../src/core/errors.js';
import { Ledger } from '../src/core/ledger.js';
import { existingScripts, expertEnv, generateBatch, validateExpert } from '../src/editorial/library.js';
import { BudgetCeilingError } from '../src/editorial/meter.js';
import { safeJson } from '../src/editorial/research.js';
import { checkDescriptions } from '../src/editorial/descriptions.js';
import { emptyEditorial } from '../src/editorial/types.js';
import { checkExpertCta, ctaContextFromEnv, resolveExpertCta } from '../src/expert/cta.js';
import { ExpertPlanZ } from '../src/expert/plan.js';
import { checkExpertScript } from '../src/expert/script.js';
import { loadKnowledge } from '../src/generator/knowledge.js';
import { planText } from '../src/generator/quality.js';
import { checkEpisode } from '../src/video/engine/validate.js';

const args = process.argv.slice(2);
const execute = args[0] === '--execute';
const approvedRub = execute ? Number(args[1]) : 0;
if (args.length && (!execute || args.length !== 2 || !Number.isFinite(approvedRub) || approvedRub <= 0)) {
  throw new Error('Использование: tsx scripts/cf052-script-diagnostic.ts [--execute <согласованный максимум в рублях>]');
}
const env = expertEnv(parseEnv({ ...process.env, USD_RUB_RATE: process.env.USD_RUB_RATE ?? (execute ? undefined : '100') }));
const model = modelFor(env, 'scripts');
const tariff = priceFor(env, model);
const explicitPricing = tariff?.source === 'OPENAI_PRICES' || tariff?.source === 'OPENAI_PRICE_*';
const configuredModel = !!(env.OPENAI_MODEL_SCRIPTS ?? env.OPENAI_MODEL);
const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
if (execute) {
  if (!env.IS_RAILWAY || !env.DATA_ON_VOLUME) {
    throw new Error('Платный запуск требует текущего сервиса Railway и его подключённого Volume.');
  }
  if (env.BUDGET_PER_OPERATION_RUB !== 5 || env.BUDGET_DAILY_RUB !== 20 || env.BUDGET_MONTHLY_RUB !== 300) {
    throw new Error('Текущие лимиты отличаются от 5/20/300 ₽. Запрос остановлен.');
  }
  if (!configuredModel || !explicitPricing || !env.USD_RUB_RATE || !env.OPENAI_API_KEY || !env.PAID_OPERATIONS_ALLOWED || !process.env.CF_DATA_DIR) {
    throw new Error('Для запроса необходимы утверждённые модель, тариф и курс, доступ к OpenAI и журналу, разрешение платных операций.');
  }
  accessSync(ledger.file, constants.R_OK | constants.W_OK);
  accessSync(path.dirname(ledger.file), constants.W_OK);
}

const statePath = path.join(env.CF_DATA_DIR, 'bot', 'state.json');
const editorial = process.env.CF_DATA_DIR && existsSync(statePath)
  ? ((JSON.parse(readFileSync(statePath, 'utf8')) as BotState).editorial ?? emptyEditorial())
  : emptyEditorial();
const existing = Object.values(editorial.scripts)
  .filter((row) => !row.demo && row.status !== 'invalid' && row.status !== 'rejected')
  .map((row) => {
    const version = row.versions.at(-1)!;
    return { id: row.id, text: version.expertPlan ? planText(version.expertPlan) : `${version.storyboard.title}. ${version.storyboard.hook}` };
  });
const knowledge = loadKnowledge(env.AI_CAREER_DIR ?? path.join(env.CF_DATA_DIR, 'knowledge', 'ai-career'));
const now = new Date().toISOString();
const problemId = 'diagnostic';
const title = 'Отчёт из обезличенной рабочей переписки с помощью ИИ';
const description = 'Сотрудник собирает статус задач из длинного чата. Покажи, как извлечь решения, ответственных и сроки из обезличенной переписки и сверить результат с исходным текстом.';
const audience = 'обычные сотрудники компаний';
editorial.problems[problemId] = {
  id: problemId, title, description, audience,
  trigger: 'потеря времени на ручной сбор отчёта',
  evidence: 'Учебная рабочая ситуация без утверждений о статистике.',
  sources: [], humorPotential: 3, productLink: 'структура запроса и проверка ответа',
  score: 80, week: 'diagnostic', fingerprint: problemId, status: 'new', origin: 'reserve', createdAt: now,
};
const topic: KbTopic = {
  id: problemId, problemId, title, situation: description, audience,
  origin: 'reserve', pillar: 'practical_ai', category: 'practical', direction: 'pains',
  hook: '', hookType: 'other', format: '', arguments: [], potential: 80,
  facts: [], hypotheses: [], sources: [], productLink: '', trendSignals: [],
  status: 'selected', strategyVersion: 1, createdAt: now, updatedAt: now,
};
const directive = scriptDirective({ slot: 'variant', angle: 'steps' }, topic, emptyStrategy(now), knowledge.cards);
type Receipt = Awaited<ReturnType<OpenAiAdapter['generate']>>;
let receipt: Receipt | undefined;
let attempted = false;
class EstimateReady extends Error {}

try {
  const batch = await generateBatch({
    env,
    generate: async (options) => {
      const costRub = estimateScriptRequestRub(env, options);
      if (!Number.isFinite(costRub)) throw new Error('Для выбранной модели не задан тариф или курс.');
      if (execute) {
        if (costRub > approvedRub) throw new BudgetCeilingError(`оценка ${costRub.toFixed(4)} ₽ выше согласованных ${approvedRub.toFixed(2)} ₽`);
        if (attempted) throw new BudgetCeilingError('диагностика допускает один запрос');
        attempted = true;
        const modelCheck = await fetch(`https://api.openai.com/v1/models/${encodeURIComponent(model)}`, {
          headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}` },
          redirect: 'error', signal: AbortSignal.timeout(15_000),
        });
        if (!modelCheck.ok) throw new Error(`Модель недоступна для текущего ключа: HTTP ${modelCheck.status}. POST не отправлен.`);
        const originalFetch = globalThis.fetch;
        let sent = false;
        globalThis.fetch = async (input, init) => {
          if (String(input) !== 'https://api.openai.com/v1/responses' || init?.method !== 'POST' || sent) {
            throw new Error('Разрешён только один диагностический POST.');
          }
          sent = true;
          const response = await originalFetch(input, init);
          const responseCopy = response.clone();
          const capture = {
            httpStatus: response.status,
            requestId: response.headers.get('x-request-id'),
            responseBody: await responseCopy.text(),
          };
          try {
            writeFileSync(fileURLToPath(new URL('./response.json', import.meta.url)), JSON.stringify(capture, null, 2), { flag: 'wx', mode: 0o600 });
          } catch {
            console.error('Не удалось сохранить исходный ответ. Повторный POST запрещён.');
          }
          return response;
        };
        const adapter = new OpenAiAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger));
        receipt = await adapter.generate(options);
        return receipt;
      }
      console.log(JSON.stringify({
        model, configuredModel, tariff,
        productionPricingVerified: false,
        explicitPricing, exchangeRateRub: env.USD_RUB_RATE,
        maxOutputTokens: options.maxOutputTokens,
        estimatedRub: Number(costRub.toFixed(4)),
        estimatedReserveRub: Math.ceil(costRub * 100) / 100,
        aiCareerCardsAvailable: knowledge.fromAiCareer,
        historicalScripts: existing.length,
        ledgerPathConfigured: !!process.env.CF_DATA_DIR,
        ledgerFileExists: !!process.env.CF_DATA_DIR && existsSync(ledger.file),
        requestsSent: 0,
      }, null, 2));
      throw new EstimateReady();
    },
  }, editorial, [{ problemId, angle: 'main', directive }], () => 'diagnostic', {
    repair: false,
    checkPlan: (plan) => {
      const review = reviewAutopilotPlan(env, plan, { sourcedUrls: [], existing });
      return [...review.editorial, ...review.captions.errors];
    },
  });
  const result = batch.results[0]!;
  const wire = safeJson(receipt?.text ?? '') as { scripts?: unknown[] } | null;
  const rawPlan = wire?.scripts?.[0];
  const schema = ExpertPlanZ.safeParse(rawPlan);
  const reviewedPlan = schema.data;
  const full = reviewedPlan && validateExpert(env, reviewedPlan, 'diagnostic', 1, existingScripts(editorial));
  const script = full && full.version?.expert;
  const ctaContext = ctaContextFromEnv(env);
  const scriptCheck = script && checkExpertScript(script, env.YANDEX_TTS_CHARS_PER_SECOND, ctaContext);
  const editorialReview = reviewedPlan && reviewAutopilotPlan(env, reviewedPlan, { sourcedUrls: [], existing });
  console.log(JSON.stringify({
    ...result,
    reviewedPlan,
    hook: reviewedPlan?.segments[0]?.text,
    episode: full && full.version?.episode,
    activeCta: script && resolveExpertCta(script.cta, ctaContext),
    calculatedDurationSec: scriptCheck && scriptCheck.estimatedSec,
    checks: {
      schema: schema.success ? [] : schema.error.issues.map((issue) => ({ path: issue.path, message: issue.message })),
      expert: scriptCheck || null,
      cta: script ? checkExpertCta(script.cta) : null,
      storyboard: full && full.version?.episode ? checkEpisode(full.version.episode, { deferDuration: true }) : null,
      descriptions: reviewedPlan ? checkDescriptions(env, reviewedPlan.descriptions) : null,
      completeExpertValidation: (full && full.version?.validation) ?? null,
      editorialIncludingFactsAndRepetition: editorialReview ? editorialReview.editorial : null,
      platformCaptions: editorialReview ? editorialReview.captions : null,
    },
    model: receipt?.model, costRub: receipt?.costRub,
    inputTokens: receipt?.inputTokens ?? null, outputTokens: receipt?.outputTokens ?? null,
    reasoningTokens: receipt?.reasoningTokens ?? null,
    decision: result.plan ? 'GO_SCRIPT' : 'NO_GO',
  }, null, 2));
  if (!result.plan) process.exitCode = 1;
} catch (error) {
  if (error instanceof OpenAiIncompleteError) {
    console.log(JSON.stringify({
      decision: 'NO_GO', errors: [error.message], model, costRub: error.costRub,
      inputTokens: error.inputTokens ?? null, outputTokens: error.outputTokens ?? null, reasoningTokens: error.reasoningTokens ?? null,
    }, null, 2));
    process.exitCode = 1;
  } else if (!(error instanceof EstimateReady)) throw error;
}
