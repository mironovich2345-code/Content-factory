import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getEnv, PROJECT_ROOT } from '../src/config/env.js';
import { OpenAiAdapter } from '../src/adapters/openai.js';
import { modelFor } from '../src/adapters/openaiModels.js';
import { BudgetGuard } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { ExperimentBudget, capRub, planCosts } from '../src/gptnative/budget.js';
import { runExperiment, type Llm, type RenderPort } from '../src/gptnative/pipeline.js';
import { CRITIC_INSTRUCTIONS, DIRECTOR_INSTRUCTIONS, EDITOR_INSTRUCTIONS, criticInput, directorInput } from '../src/gptnative/prompts.js';
import { renderStills, renderVideoFile } from '../src/gptnative/render.js';
import { sandboxAvailable } from '../src/gptnative/sandbox.js';
import { MaterialsSchema, SCENE_PACKAGE_JSON_SCHEMA } from '../src/gptnative/types.js';
import { safeZoneBrief } from '../src/video/engine/safeZones.js';

/**
 * CF-09: один эксперимент «GPT Native Animation».
 *   npm run cf09 -- <каталог материалов> [--out <каталог>] [--check-models] [--approve-rub <N>]
 *
 * Без --approve-rub — БЕСПЛАТНЫЙ режим: проверка изоляции, смета, (с --check-models) бесплатная проверка доступности моделей
 * через GET /v1/models. Платных запросов нет. С --approve-rub N (≤100) — платный запуск в пределах N ₽ (жёсткий потолок 100 ₽).
 */
const args = process.argv.slice(2);
const flag = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const dir = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--out' && args[args.indexOf(a) - 1] !== '--approve-rub');
if (!dir) { console.error('Использование: npm run cf09 -- <каталог материалов> [--out <каталог>] [--check-models] [--approve-rub <N>]'); process.exit(2); }
const materialsDir = path.resolve(dir);
const out = path.resolve(flag('--out') ?? path.join('out', 'cf09', path.basename(materialsDir)));
const approved = flag('--approve-rub') !== undefined ? Number(flag('--approve-rub')) : undefined;
const base = getEnv();
const env = { ...base, CF09_BUDGET_RUB: Math.min(100, approved ?? base.CF09_BUDGET_RUB) } as typeof base;
const materials = MaterialsSchema.parse(JSON.parse(readFileSync(path.join(materialsDir, 'materials.json'), 'utf8')));
mkdirSync(out, { recursive: true });

console.log(`Окружение (только имена, значения не выводятся): OPENAI_API_KEY ${base.OPENAI_API_KEY ? 'задан' : 'НЕ задан'}, USD_RUB_RATE ${base.USD_RUB_RATE ?? 'НЕ задан'}, QC_IMAGE_INPUT_TOKENS ${base.QC_IMAGE_INPUT_TOKENS ?? 'НЕ задан'}`);
const sb = await sandboxAvailable();
console.log(`Изоляция (unshare: сеть/процессы/файлы): ${sb.ok ? 'доступна' : `НЕДОСТУПНА — ${sb.reason}`}`);
const transcript = materials.lines.map((l) => l.text).join(' ');
const plan = planCosts(env, {
  directorInTokens: Math.ceil((DIRECTOR_INSTRUCTIONS.length + directorInput(materials).length + JSON.stringify(SCENE_PACKAGE_JSON_SCHEMA).length) / 2) + 200,
  editorInTokens: Math.ceil(EDITOR_INSTRUCTIONS.length / 2) + 4000,
  criticInTokens: Math.ceil((CRITIC_INSTRUCTIONS.length + criticInput(materials, [], transcript, safeZoneBrief()).length) / 2) + 400,
  imagesPerCritic: 14, imageTokens: env.QC_IMAGE_INPUT_TOKENS ?? 300, nScenes: Math.max(6, Math.round(materials.totalSec / 5)),
});
console.log(`Модели: анимация ${modelFor(env, 'native')} (reasoning ${env.CF09_REASONING_EFFORT ?? 'low'}), проверки ${modelFor(env, 'native_aux')}. Конфигурация ${plan.config}.`);
for (const r of plan.rows) console.log(`  ${r.step.padEnd(48)} ${r.model.padEnd(14)} худший ${r.worstRub.toFixed(2)} ₽, ожидаемый ${r.expectedRub.toFixed(2)} ₽`);
console.log(`ИТОГО: худший случай ${plan.worstTotalRub.toFixed(2)} ₽, ожидаемо ${plan.expectedTotalRub.toFixed(2)} ₽, потолок ${capRub(env)} ₽ (курс ${plan.rate} ₽/$).`);
for (const n of plan.notes) console.log(`  ! ${n}`);
writeFileSync(path.join(out, 'estimate.json'), JSON.stringify(plan, null, 2));

const key = env.OPENAI_API_KEY ? new OpenAiAdapter(env, Ledger.inDataDir(out), new BudgetGuard({ paidAllowed: false, perOperationRub: 0, dailyRub: 0, monthlyRub: 0, persistentLedger: true }, Ledger.inDataDir(out))) : undefined;
if (args.includes('--check-models')) {
  if (!key) console.log('OPENAI_API_KEY не задан — проверка доступности моделей невозможна (запустите там, где есть ключ).');
  else {
    const ids = await key.listModels();
    for (const m of [modelFor(env, 'native'), modelFor(env, 'native_aux')]) console.log(`Модель ${m}: ${ids.includes(m) ? 'ДОСТУПНА аккаунту' : 'НЕ найдена в списке аккаунта (автоподмены нет — остановка)'}`);
  }
}
if (approved === undefined) { console.log('Платных запросов не выполнено (нет --approve-rub). Смета: estimate.json'); process.exit(0); }
if (!sb.ok) { console.error('Платный запуск остановлен: безопасная изоляция недоступна на этой инфраструктуре.'); process.exit(3); }
if (!(approved > 0) || approved > 100) { console.error('--approve-rub должен быть в пределах (0; 100].'); process.exit(2); }
if (!plan.fits) { console.error('Astra не укладывается в потолок — запуск остановлен. Переход на Luna режиссёром — только по вашему решению.'); process.exit(3); }
if (!Number.isFinite(plan.worstTotalRub)) { console.error('Цена неизвестна (курс или тариф модели) — запуск заблокирован.'); process.exit(3); }
if (!key) { console.error('OPENAI_API_KEY не задан.'); process.exit(3); }

// отдельный экспериментальный бюджет и журнал; production-лимиты и журнал не используются и не меняются
const ledger = Ledger.inDataDir(out);
const guard = new BudgetGuard({ paidAllowed: true, perOperationRub: approved, dailyRub: approved, monthlyRub: approved, persistentLedger: true }, ledger);
const adapter = new OpenAiAdapter(env, ledger, guard);
const llm: Llm = { generate: (c) => adapter.generate({ instructions: c.instructions, input: c.input, images: c.images, jsonSchema: c.jsonSchema, maxOutputTokens: c.maxOutputTokens, operation: c.operation, task: c.task, allowPaid: true, videoId: `cf09-${materials.title}` }) };
const hideDirs = [env.CF_DATA_DIR, '/root', '/data'];
const renderEnv = { hideDirs, hideFiles: [path.join(PROJECT_ROOT, '.env'), path.join(PROJECT_ROOT, '.env.local')].filter(existsSync), workDir: path.join(out, 'sandbox'), browser: process.env.REMOTION_BROWSER_EXECUTABLE };
const render: RenderPort = {
  stills: (m, scenes, frames) => renderStills(renderEnv, m, scenes, frames),
  video: (m, scenes, file) => renderVideoFile(renderEnv, m, scenes, file),
};
const result = await runExperiment({ env, materials, llm, render, outDir: out, budget: new ExperimentBudget(Math.min(approved, capRub(env))), materialsDir, log: (s) => console.log(s) });
writeFileSync(path.join(out, 'report.json'), JSON.stringify(result, null, 2));
console.log(`Итог: ${result.verdict}; потрачено ${result.spentRub.toFixed(2)} ₽ из ${result.capRub} ₽${result.stoppedBecause ? `; остановка: ${result.stoppedBecause}` : ''}`);
if (result.best?.file) console.log(`Лучшая версия: v${result.best.v}, оценка ${result.best.score}, файл ${result.best.file}${result.accepted ? '' : ' (НЕ допущена QC — только для сравнения)'}`);
