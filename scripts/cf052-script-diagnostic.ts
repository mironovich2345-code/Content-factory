import { estimateScriptRequestRub, OpenAiAdapter } from '../src/adapters/openai.js';
import { modelFor } from '../src/adapters/openaiModels.js';
import { parseEnv } from '../src/config/env.js';
import { expertEnv, generateBatch } from '../src/editorial/library.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { BudgetCeilingError } from '../src/editorial/meter.js';
import { emptyEditorial } from '../src/editorial/types.js';

const args = process.argv.slice(2);
const execute = args[0] === '--execute';
const approvedRub = execute ? Number(args[1]) : 0;
if (args.length && (!execute || args.length !== 2 || !Number.isFinite(approvedRub) || approvedRub <= 0)) {
  throw new Error('Использование: tsx scripts/cf052-script-diagnostic.ts [--execute <максимум-в-рублях>]');
}
if (execute && !process.env.CF_DATA_DIR) throw new Error('Укажите CF_DATA_DIR согласованного журнала расходов.');

const env = expertEnv(parseEnv(execute ? process.env : {
  OPENAI_MODEL: process.env.OPENAI_MODEL,
  OPENAI_MODEL_SCRIPTS: process.env.OPENAI_MODEL_SCRIPTS,
  OPENAI_PRICES: process.env.OPENAI_PRICES,
  USD_RUB_RATE: process.env.USD_RUB_RATE ?? '100',
  OPENAI_SCRIPT_MAX_OUTPUT_TOKENS: process.env.OPENAI_SCRIPT_MAX_OUTPUT_TOKENS,
}));
const editorial = emptyEditorial();
const problemId = 'diagnostic';
editorial.problems[problemId] = {
  id: problemId,
  title: 'Отчёты из переписки без ручного копирования',
  description: 'Сотрудник собирает статус задач из длинного чата. Покажи, как выделить решения, ответственных и сроки из обезличенной переписки и проверить результат.',
  audience: 'офисные сотрудники',
  trigger: 'потеря времени на ручной сбор отчёта',
  evidence: 'Учебная рабочая ситуация без утверждений о статистике.',
  sources: [],
  humorPotential: 3,
  productLink: 'структура запроса и проверка ответа',
  score: 80,
  week: 'diagnostic',
  fingerprint: problemId,
  status: 'new',
  origin: 'reserve',
  createdAt: new Date().toISOString(),
};

class EstimateReady extends Error {}
let sent = false;
try {
  const result = await generateBatch({
    env,
    generate: async (options) => {
      if (sent) throw new BudgetCeilingError('диагностика допускает один запрос без автоматической правки');
      const costRub = estimateScriptRequestRub(env, options);
      if (!Number.isFinite(costRub)) throw new Error('Для выбранной модели не задан тариф или курс.');
      if (execute) {
        if (costRub > approvedRub) throw new BudgetCeilingError('оценка выше отдельно согласованной суммы');
        const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
        const adapter = new OpenAiAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger));
        sent = true;
        return adapter.generate(options);
      }
      console.log(JSON.stringify({
        model: modelFor(env, 'scripts'),
        maxOutputTokens: options.maxOutputTokens,
        estimatedRub: Number(costRub.toFixed(4)),
        estimatedReserveRub: Math.ceil(costRub * 100) / 100,
        exchangeRateRub: env.USD_RUB_RATE,
        requestsSent: 0,
      }, null, 2));
      throw new EstimateReady();
    },
  }, editorial, [{ problemId, angle: 'main' }], () => 'diagnostic');
  console.log(JSON.stringify({ costRub: result.costRub, ...result.results[0] }, null, 2));
  if (!result.results[0]?.plan) process.exitCode = 1;
} catch (error) {
  if (!(error instanceof EstimateReady)) throw error;
}
