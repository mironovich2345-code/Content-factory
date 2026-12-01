import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv, PROJECT_ROOT } from '../src/config/env.js';
import { estimateAsrRub, estimateVisionRub } from '../src/adapters/pricing.js';
import { sha256File } from '../src/bot/compare.js';
import { mixAudio } from '../src/production/mix.js';
import { planSfx } from '../src/production/sfxPlan.js';
import { SimulatedRecognizer } from '../src/qc/asr.js';
import { fmtTc, runQc } from '../src/qc/qc.js';
import { FakeVisionReviewer, QC_INSTRUCTIONS } from '../src/qc/vision.js';
import { parseEpisode } from '../src/video/engine/schema.js';

/**
 * Приёмка ИИ-контроля качества (CF-03.4) на РЕАЛЬНЫХ MP4 (бесплатно):
 *  1) корректный эталон GENNADY 3.0 (рендер + озвучка, scripts/produce-demo.ts);
 *  2) обрезанный текст — кадр сдвинут на 160 px влево (FFmpeg crop+pad);
 *  3) нарушенная синхронизация — звук задержан на 1 с;
 *  4) отсутствующая озвучка — дорожка пересведена без голоса (музыка и эффекты);
 *  5) дефектный CTA — финал обрезан на 3 с.
 * ИИ-части (кадры, распознавание) — бесплатные имитации API; технические, звуковые и OCR-проверки — настоящие.
 *   DEMO: npx tsx scripts/produce-demo.ts ai-more-work (DEMO_TTS=espeak) → npx tsx scripts/qc-acceptance.ts
 */
const root = path.join(PROJECT_ROOT, 'out', 'qc');
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
const ref = path.join(PROJECT_ROOT, 'out', 'produce', 'ai-more-work-voiced.mp4');
const episode = parseEpisode(JSON.parse(readFileSync(path.join(PROJECT_ROOT, 'out', 'produce', 'ai-more-work-episode.json'), 'utf8')));
const dataDir = path.join(PROJECT_ROOT, 'out', 'produce', 'data');
const env = parseEnv({ CF_DATA_DIR: dataDir, QC_AI_ENABLED: 'true', QC_VISION_CONFIRMED: 'true', USD_RUB_RATE: '100' });
const ff = (args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', ref]).toString());

const v = (n: string) => path.join(root, n);
copyFileSync(ref, v('1-ok.mp4'));
ff(['-i', ref, '-vf', 'crop=iw-160:ih:160:0,pad=1080:1920:0:0:color=0xF3EBDD', '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'copy', v('2-cut-text.mp4')]);
ff(['-i', ref, '-c:v', 'copy', '-af', `adelay=1000:all=1,atrim=0:${dur.toFixed(3)}`, '-c:a', 'aac', '-b:a', '192k', v('3-desync.mp4')]);
// без голоса: тишина вместо речи + эффекты и музыка тем же сведением
const silent = path.join(root, 'silent.wav');
ff(['-f', 'lavfi', '-i', `anullsrc=r=48000:cl=mono`, '-t', dur.toFixed(3), silent]);
const mix = await mixAudio({ voiceTrack: silent, sfx: planSfx(episode), durationSec: dur, dataDir, workDir: path.join(root, 'mix'), levels: { voiceDb: 0, sfxDb: -8, musicDb: -22, music: true, targetLufs: -14, truePeakDb: -1.5 } });
ff(['-i', ref, '-i', mix.file, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'copy', '-shortest', v('4-no-voice.mp4')]);
ff(['-i', ref, '-t', (dur - 3).toFixed(3), '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '192k', v('5-cta-cut.mp4')]);

const cases = [
  ['1-ok.mp4', 'Корректный эталон GENNADY 3.0'],
  ['2-cut-text.mp4', 'Обрезанный текст (кадр сдвинут на 160 px)'],
  ['3-desync.mp4', 'Нарушенная синхронизация (звук +1 с)'],
  ['4-no-voice.mp4', 'Отсутствует озвучка'],
  ['5-cta-cut.mp4', 'Дефектный CTA (финал обрезан на 3 с)'],
] as const;
// имитация ответа модели: одинаковая для всех роликов (модель в тесте ничего не «видит» — находки дают
// настоящие инструментальные проверки, ИИ-часть проверяет обвязку: кадры, бюджет, вердикт, кеш)
const vision = () => new FakeVisionReviewer({ scores: { hook: 18, value: 18, visual: 17, dynamics: 13, audio: 13, cta: 9 }, summary: 'имитация: кадры читаемы, графика соответствует речи' });
const results = [];
for (const [file, title] of cases) {
  const f = v(file);
  const started = Date.now();
  const r = await runQc({ env, file: f, sha256: await sha256File(f), episode, workDir: path.join(root, 'work', file), cacheDir: path.join(root, 'cache'), vision: vision(), recognizer: (a) => new SimulatedRecognizer(episode, a), videoId: file });
  results.push({ file, title, ms: Date.now() - started, report: r });
  writeFileSync(path.join(root, `${file}.qc.json`), JSON.stringify(r, null, 2));
  console.log(`${title}: ${r.verdict}${r.score !== undefined ? ` ${r.score}/100` : ''}, проблем ${r.issues.length}, ${((Date.now() - started) / 1000).toFixed(1)} с`);
}

// прогноз стоимости ИИ-проверки (ПРИМЕР тарифов — подтвердить по выбранным моделям до включения)
const frames = env.QC_FRAMES_MAX;
const scen = [
  { name: 'gpt-6-luna ($0,10 / $0,50 за 1M), 85 токенов на кадр, распознавание $0,006/мин', env: parseEnv({ CF_DATA_DIR: dataDir, USD_RUB_RATE: '100', QC_IMAGE_INPUT_TOKENS: '85', QC_ASR_USD_PER_MIN: '0.006' }), model: 'gpt-6-luna' },
  { name: 'модель $2,50 / $10 за 1M, 85 токенов на кадр, распознавание $0,006/мин', env: parseEnv({ CF_DATA_DIR: dataDir, USD_RUB_RATE: '100', QC_IMAGE_INPUT_TOKENS: '85', QC_ASR_USD_PER_MIN: '0.006', OPENAI_PRICES: 'vision-x=2.5/10' }), model: 'vision-x' },
  { name: 'тарифы не заданы', env: parseEnv({ CF_DATA_DIR: dataDir, USD_RUB_RATE: '100' }), model: 'gpt-6-luna' },
];
const prompt = 'x'.repeat(QC_INSTRUCTIONS.length + 4200);
const forecast = scen.map((s) => {
  const vis = estimateVisionRub(s.env, prompt, frames, 1500, s.model);
  const asr = estimateAsrRub(s.env, 60);
  return { scenario: s.name, visionRub: vis, asrRub: asr, perVideoRub: vis + asr, per120Rub: (vis + asr) * 120 };
});
writeFileSync(path.join(root, 'acceptance.json'), JSON.stringify({ results: results.map((x) => ({ file: x.file, title: x.title, ms: x.ms, verdict: x.report.verdict, score: x.report.score, issues: x.report.issues, checks: x.report.checks.map((c) => ({ id: c.id, status: c.status, reason: c.reason, metrics: c.metrics })) })), forecast }, null, 2));
for (const x of results) {
  console.log(`\n## ${x.title}: ${x.report.verdict}`);
  for (const i of x.report.issues.filter((i) => i.severity !== 'minor').slice(0, 6)) console.log(`  ${i.at !== undefined ? fmtTc(i.at) : '—'} [${i.severity}/${i.area}] ${i.problem}`);
}
console.log('\nПрогноз:', JSON.stringify(forecast));
