import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv, PROJECT_ROOT } from '../src/config/env.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { loadEpisode } from '../src/bot/catalog.js';
import { applyLook } from '../src/video/engine/lookFit.js';
import type { LookId } from '../src/video/characters/specs.js';
import { renderPlanFor } from '../src/bot/renderPlan.js';
import { probeVideo } from '../src/bot/compare.js';
import { FakeTtsTransport } from '../src/production/fakeTts.js';
import { EspeakTtsTransport } from '../src/production/espeakTts.js';
import { voicingForecast } from '../src/production/voicing.js';
import { produceVoiced } from '../src/production/produce.js';
import { renderEpisodeIsolated } from '../src/video/renderRunner.js';

/**
 * Бесплатный сквозной прогон производства со звуком: тестовая озвучка (FakeTtsTransport, без сети и оплаты),
 * настоящий рендер, эффекты, музыка, нормализация, наложение звука.
 *   npx tsx scripts/produce-demo.ts [episode]
 */
const id = process.argv[2] ?? 'tasks-200';
const out = path.join(PROJECT_ROOT, 'out', 'produce');
const dataDir = path.join(out, 'data');
mkdirSync(dataDir, { recursive: true });
const env = parseEnv({
  CF_DATA_DIR: dataDir,
  PAID_OPERATIONS_ALLOWED: 'true',
  YANDEX_SPEECHKIT_API_KEY: 'fake-yandex-api-key-000', // cf-allow-fake-secret
  YANDEX_FOLDER_ID: 'fake-folder',
  RENDER_CONCURRENCY: process.env.RENDER_CONCURRENCY ?? '1',
});
const ledger = Ledger.inDataDir(dataDir);
// DEMO_TTS=espeak — локальный открытый синтез (настоящие слова, робоголос) для проверки синхронизации; иначе тестовый тон
const transport = process.env.DEMO_TTS === 'espeak' ? new EspeakTtsTransport() : new FakeTtsTransport();
const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), transport);
const forecast = voicingForecast(env, loadEpisode(id), speechkit);
console.log(`[прогноз] запросов SpeechKit: ${forecast.requests}, реплик: ${forecast.lines}, ≈ ${forecast.rub.toFixed(2)} ₽`);
const started = Date.now();
const r = await produceVoiced({
  env,
  // CF-04: образ Геннадия как в производстве (DEMO_LOOK, по умолчанию — GENNADY_LOOK из окружения) с подгонкой кадра
  episode: applyLook(loadEpisode(id), (process.env.DEMO_LOOK as LookId | undefined) ?? env.GENNADY_LOOK).episode,
  projectId: `demo-${id}`,
  out: path.join(out, `${id}-voiced.mp4`),
  workDir: path.join(out, 'work', id),
  dataDir,
  speechkit,
  budget: { remainingRub: () => 10, spend: async () => {} },
  onStage: (s) => console.log(`[этап] ${s}`),
  onLine: (i, n, l) => console.log(`[озвучка] ${i}/${n} ${l.character}: ${l.durationSec} с${l.cached ? ' (кеш)' : ''}`),
  renderVideo: async (episode, envelope, file) => {
    const plan = renderPlanFor(env, { episode, platform: 'youtube', out: file, workDir: path.join(out, 'work', id, 'segments') });
    plan.inputProps = { ...plan.inputProps, envelope };
    await renderEpisodeIsolated(plan);
  },
});
const meta = await probeVideo(path.join(out, `${id}-voiced.mp4`));
const summary = {
  file: `out/produce/${id}-voiced.mp4`,
  totalSec: Math.round((Date.now() - started) / 1000),
  durationSec: r.durationSec,
  meta,
  transport: transport.name,
  forecast,
  tempo: r.tempo,
  lines: r.lines.map((l) => ({ character: l.character, text: l.text, sec: l.durationSec, cached: l.cached, rub: l.costRub, chunk: l.chunk, align: l.align, phrases: l.phrases })),
  scenes: r.episode.scenes.map((s) => ({ id: s.id, duration: s.duration, lines: s.lines.map((l) => [l.t, l.d, l.text]), screens: s.screens.map((x) => ({ t: x.t, d: x.d, items: x.items.map((i) => i.t) })) })),
  timeline: r.timeline.map((t) => ({ scene: t.scene, line: t.line, start: t.startSec, dur: t.durationSec })),
  sfx: r.sfx,
  audio: r.audio,
  costRub: r.costRub,
  ledger: ledger.readAll().filter((e) => e.provider === 'yandex-speechkit').map((e) => ({ status: e.status, rub: e.estimatedCostRub, video: e.videoId })),
};
writeFileSync(path.join(out, `${id}-summary.json`), JSON.stringify(summary, null, 2));
// утверждённая раскадровка после синхронизации с озвучкой — эталон для проверки качества (CF-03.4)
writeFileSync(path.join(out, `${id}-episode.json`), JSON.stringify(r.episode, null, 2));
console.log(JSON.stringify({ tempo: r.tempo, totalSec: summary.totalSec, durationSec: r.durationSec, meta, audio: r.audio, costRub: r.costRub, lines: r.lines.length, sfx: r.sfx.length }, null, 2));
