import path from 'node:path';
import { getEnv } from '../src/config/env.js';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { BotStore } from '../src/bot/store.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { exportMaterials } from '../src/gptnative/export.js';

/**
 * CF-09: экспорт материалов ролика для эксперимента (только чтение).
 *   npm run cf09:export -- <каталог данных> <projectId> <каталог вывода>
 * Пример для p34 на копии данных Volume: npm run cf09:export -- /path/to/data-copy p34 out/cf09/p34
 * Ничего не платит: озвучка берётся из кеша; нет в кеше — отказ. Секреты в вывод не попадают.
 */
const [dataDir, projectId, outDir] = process.argv.slice(2);
if (!dataDir || !projectId || !outDir) {
  console.error('Использование: npm run cf09:export -- <каталог данных> <projectId> <каталог вывода>');
  process.exit(2);
}
const env = { ...getEnv(), CF_DATA_DIR: path.resolve(dataDir), PAID_OPERATIONS_ALLOWED: false } as ReturnType<typeof getEnv>;
const store = new BotStore(env.CF_DATA_DIR);
const project = store.snapshot().projects[projectId];
if (!project) { console.error(`проект ${projectId} не найден`); process.exit(1); }
const ledger = new Ledger(path.join(path.resolve(outDir), '.ledger', 'operations.jsonl'));
const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger));
const m = await exportMaterials({ env, project, speechkit, dataDir: env.CF_DATA_DIR, outDir: path.resolve(outDir) });
console.log(`Экспортировано: «${m.title}», ${m.lines.length} реплик, ${m.totalSec} с → ${path.resolve(outDir)}`);
