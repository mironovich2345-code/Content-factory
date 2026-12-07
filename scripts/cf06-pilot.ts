import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync } from 'node:fs';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { parseEnv, PROJECT_ROOT } from '../src/config/env.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { compileExpert } from '../src/expert/script.js';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { planToScript } from '../src/expert/plan.js';
import { produceVoiced } from '../src/production/produce.js';
import { FakeTtsTransport } from '../src/production/fakeTts.js';
import { renderVideo } from '../src/video/render.js';

/**
 * Локальный пилот CF-06: полный рендер Remotion (настоящий Геннадий, субтитры, сцены) + озвучка и микс.
 * Платных запросов нет: голос — тестовый транспорт (синтетический, НЕ Василий), реальный голос проверяется только в production.
 *   npx tsx scripts/cf06-pilot.ts [индекс фикстуры]
 */
const idx = Number(process.argv[2] ?? 0);
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'cf06-pilot-'));
const env = parseEnv({ CF_DATA_DIR: dataDir, PAID_OPERATIONS_ALLOWED: 'true', YANDEX_SPEECHKIT_API_KEY: 'fake-yandex-api-key-000', YANDEX_FOLDER_ID: 'fake-folder', QC_ENABLED: 'true' }); // cf-allow-fake-secret
const ledger = Ledger.inDataDir(dataDir);
const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), new FakeTtsTransport());
const plan = EXPERT_PLAN_FIXTURES[idx % EXPERT_PLAN_FIXTURES.length]!;
const episode = compileExpert(planToScript(plan, `pilot${idx}`), undefined, { direct: true });
const out = path.join(PROJECT_ROOT, 'out', 'cf06', `pilot-${idx}.mp4`);
mkdirSync(path.dirname(out), { recursive: true });
let last = -1;
const r = await produceVoiced({
  env,
  episode,
  projectId: `pilot${idx}`,
  out,
  workDir: path.join(dataDir, 'work'),
  dataDir,
  speechkit,
  onStage: (s) => console.log('stage', s),
  renderVideo: async (ep, envelope, file) => {
    await renderVideo({
      id: 'Episode',
      props: { episode: ep, platform: 'youtube', chatplaceConfirmed: [], envelope },
      out: file,
      onProgress: (p) => {
        const pct = Math.floor(p * 10) * 10;
        if (pct !== last) console.log(`progress ${(last = pct)}%`);
      },
    });
  },
});
console.log(JSON.stringify({ out, title: plan.title, durationSec: r.durationSec, tempo: r.tempo, costRub: r.costRub }));
process.exit(0);
