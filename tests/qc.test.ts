import { FAKE } from './helpers.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.js';
import { sha256File } from '../src/bot/compare.js';
import { loadEpisode } from '../src/bot/catalog.js';
import { visibleLength, NOTICE_MAX } from '../src/bot/ui.js';
import { episodeDurationSec, type EpisodeT } from '../src/video/engine/schema.js';
import { type Activity, lineWindows, speechActivity, speechChecks } from '../src/qc/audio.js';
import { compareTranscript, SimulatedRecognizer, type Recognizer } from '../src/qc/asr.js';
import { sampleTimes } from '../src/qc/frames.js';
import { qcForecast } from '../src/qc/providers.js';
import { runQc, verdictOf } from '../src/qc/qc.js';
import { autoReworkPlan } from '../src/qc/rework.js';
import { qcCaption, qcDetails, summarize } from '../src/qc/summary.js';
import { technicalCheck } from '../src/qc/technical.js';
import type { QcCheck, QcIssue } from '../src/qc/types.js';
import { FakeVisionReviewer, VisionResponseError, type VisionReviewer } from '../src/qc/vision.js';

/**
 * CF-03.4: автопроверка на НАСТОЯЩИХ MP4, собранных FFmpeg (видео 1080×1920 с движением, «речь» — тон с
 * модуляцией по слогам строго в окнах реплик эталонной раскадровки, музыка — ровный аккорд). ИИ-части — имитации.
 */
const tmp = mkdtempSync(path.join(os.tmpdir(), 'cf-qc-'));
const ep: EpisodeT = loadEpisode('ai-more-work');
const dur = Math.round(episodeDurationSec(ep) * 1000) / 1000;
const f = (n: string) => path.join(tmp, n);
const ff = (args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { maxBuffer: 64 * 1024 * 1024 });
const baseEnv = parseEnv({ CF_DATA_DIR: tmp, USD_RUB_RATE: '100' });
const aiEnv = parseEnv({ CF_DATA_DIR: tmp, USD_RUB_RATE: '100', QC_AI_ENABLED: 'true', QC_VISION_CONFIRMED: 'true' });

/** «Речь» в окнах реплик (+ сдвиг), опционально — ровная музыка под ней. */
function speechExpr(shift = 0, music = true, voice = true): string {
  const win = lineWindows(ep).map((l) => `between(t,${(l.start + shift).toFixed(2)},${(l.end + shift - 0.05).toFixed(2)})`).join('+');
  const sp = voice ? `(${win})*0.45*(0.6*sin(2*PI*320*t)+0.3*sin(2*PI*960*t))*(0.5+0.5*sin(2*PI*4.5*t))` : '0';
  const mu = music ? '0.02*(sin(2*PI*440*t)+sin(2*PI*554*t))' : '0';
  return `${sp}+${mu}`;
}
function makeAudio(name: string, expr: string, seconds = dur) {
  ff(['-f', 'lavfi', '-i', `aevalsrc='${expr}':s=48000:d=${seconds}`, '-af', 'loudnorm=I=-14:TP=-1.5', '-ar', '48000', '-c:a', 'aac', '-b:a', '128k', f(name)]);
}
const mux = (video: string, audio: string, out: string, extra: string[] = []) => ff(['-i', f(video), '-i', f(audio), '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'copy', ...extra, f(out)]);

beforeAll(() => {
  ff(['-f', 'lavfi', '-i', `testsrc2=s=1080x1920:r=30:d=${dur}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '35', '-pix_fmt', 'yuv420p', f('v.mp4')]);
  makeAudio('ok.m4a', speechExpr());
  makeAudio('late.m4a', speechExpr(1));
  makeAudio('music.m4a', speechExpr(0, true, false));
  mux('v.mp4', 'ok.m4a', 'ok.mp4');
  mux('v.mp4', 'late.m4a', 'late.mp4');
  mux('v.mp4', 'music.m4a', 'novoice.mp4');
  ff(['-i', f('ok.mp4'), '-t', (dur - 3).toFixed(2), '-c', 'copy', f('cut.mp4')]);
  ff(['-f', 'lavfi', '-i', `color=c=0x777777:s=720x1280:r=25:d=${dur}`, '-i', f('ok.m4a'), '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-shortest', f('small.mp4')]);
}, 300_000);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const run = async (file: string, o: Partial<Parameters<typeof runQc>[0]> = {}) =>
  runQc({ env: baseEnv, file: f(file), sha256: await sha256File(f(file)), episode: ep, workDir: f(`w-${file}-${Math.random()}`), cacheDir: f('cache'), ...o });
const good = { hook: 18, value: 18, visual: 17, dynamics: 13, audio: 13, cta: 9 };

describe('CF-03.4: технические проверки по фактическому MP4', () => {
  it('эталон: 1080×1920, 30 к/с, звук, без чёрных кадров и обрыва', async () => {
    const t = await technicalCheck(f('ok.mp4'), 'x', ep);
    const st = Object.fromEntries(t.checks.map((c) => [c.id, c.status]));
    expect(st).toMatchObject({ format: 'passed', 'audio-stream': 'passed', duration: 'passed', version: 'passed', decode: 'passed', black: 'passed', static: 'passed', clipping: 'passed' });
    expect(t.critical).toBe(false);
  });
  it('неверный формат — критично', async () => {
    const t = await technicalCheck(f('small.mp4'), 'x', ep);
    expect(t.issues.find((i) => i.check === 'format')?.severity).toBe('critical');
  });
  it('чужая версия — критично', async () => {
    // Хеш проверяется независимо от геометрии. Берём лёгкий файл той же длительности.
    const v = await technicalCheck(f('small.mp4'), 'aaa', ep, { expectedSha256: 'bbb' });
    expect(Math.abs(v.info.durationSec - dur)).toBeLessThanOrEqual(0.2);
    expect(v.checks.find((c) => c.id === 'version')?.status).toBe('failed');
    expect(v.issues.find((i) => i.check === 'version')).toMatchObject({ severity: 'critical', problem: expect.stringContaining('sha256') });
  });
  it('обрезанный файл не совпадает с утверждённой раскадровкой', async () => {
    const t = await technicalCheck(f('cut.mp4'), 'x', ep);
    expect(t.issues.some((i) => i.check === 'version' && i.severity === 'critical')).toBe(true);
  });
});

describe('CF-03.4: речь по фактической дорожке', () => {
  it('речь найдена во всех репликах, синхронно с субтитрами', async () => {
    const a = await speechActivity(f('ok.mp4'), f('a1.raw'));
    const r = speechChecks(a, ep, dur);
    const st = Object.fromEntries(r.checks.map((c) => [c.id, c.status]));
    expect(st).toMatchObject({ 'voice-present': 'passed', 'subtitle-sync': 'passed', 'cta-voiced': 'passed', balance: 'passed' });
    expect(Math.abs(r.metrics.medianOffset)).toBeLessThan(0.2);
  });
  it('ровная музыка без голоса — не речь: озвучка отсутствует (критично)', async () => {
    const a = await speechActivity(f('novoice.mp4'), f('a2.raw'));
    const r = speechChecks(a, ep, dur);
    expect(r.checks.find((c) => c.id === 'voice-present')?.status).toBe('failed');
    expect(r.issues.some((i) => i.check === 'voice-present' && i.severity === 'critical')).toBe(true);
  });
  it('звук задержан на 1 с — рассинхрон с таймкодом и оценкой сдвига', async () => {
    const a = await speechActivity(f('late.mp4'), f('a3.raw'));
    const r = speechChecks(a, ep, dur);
    const i = r.issues.find((x) => x.check === 'subtitle-sync')!;
    expect(i.severity).toBe('critical');
    expect(r.metrics.medianOffset).toBeGreaterThan(0.7);
    expect(r.metrics.medianOffset).toBeLessThan(1.3);
  });
});

describe('CF-03.4: сверка транскрипции со сценарием', () => {
  const words = () => {
    const out: { word: string; start: number; end: number }[] = [];
    for (const l of lineWindows(ep)) {
      const ws = l.text.split(/\s+/).map((w) => w.replace(/[.,!?:;«»"—…]/g, '')).filter(Boolean);
      ws.forEach((w, i) => out.push({ word: w, start: l.start + (i / ws.length) * (l.end - l.start), end: l.start + ((i + 1) / ws.length) * (l.end - l.start) }));
    }
    return out;
  };
  it('полное совпадение — пройдено', () => {
    const c = compareTranscript(ep, words(), dur);
    expect(c.checks[0]!.status).toBe('passed');
    expect(c.metrics.recall).toBe(1);
  });
  it('пропуск, посторонняя фраза, ошибка произношения, CTA — с таймкодами', () => {
    const ctaLine = lineWindows(ep).find((l) => l.cta)!;
    const ws = words().filter((w) => !(w.start >= ctaLine.start - 0.01));
    ws.splice(5, 0, { word: 'реклама', start: ws[5]!.start, end: ws[5]!.start + 0.2 }, { word: 'вставка', start: ws[5]!.start + 0.2, end: ws[5]!.start + 0.4 });
    const idx = ws.findIndex((w) => w.word.toLowerCase() === 'зарплаты');
    if (idx >= 0) ws[idx] = { ...ws[idx]!, word: 'зарплаталы' };
    const c = compareTranscript(ep, ws, dur);
    expect(c.checks[0]!.status).toBe('failed');
    expect(c.issues.some((i) => /посторонняя фраза.*реклама вставка/.test(i.problem) && i.at !== undefined)).toBe(true);
    expect(c.issues.some((i) => i.check === 'cta-transcript' && i.severity === 'critical')).toBe(true);
    if (idx >= 0) expect(c.issues.some((i) => i.check === 'pronunciation')).toBe(true);
  });
});

describe('CF-03.4: вердикт, бюджет, кеш', () => {
  const chk = (status: QcCheck['status'], mandatory = true): QcCheck => ({ id: 'x', title: 'x', method: 'instrumental', mandatory, status });
  const iss = (severity: QcIssue['severity']): QcIssue => ({ check: 'x', area: 'edit', severity, problem: 'p', fix: 'f', method: 'instrumental' });
  it('пороги: 85+ принять, 70–84 доработать, <70 отклонить; критический дефект и пропуск обязательной проверки', () => {
    expect(verdictOf([chk('passed')], [], 92)).toBe('accept');
    expect(verdictOf([chk('passed')], [], 85)).toBe('accept');
    expect(verdictOf([chk('passed')], [], 84)).toBe('rework');
    expect(verdictOf([chk('passed')], [iss('major')], 95)).toBe('rework');
    expect(verdictOf([chk('passed')], [], 69)).toBe('reject');
    expect(verdictOf([chk('passed')], [iss('critical')], 100)).toBe('blocked');
    expect(verdictOf([chk('not_run')], [], 95)).toBe('incomplete');
    expect(verdictOf([chk('passed')], [], undefined)).toBe('incomplete');
    expect(verdictOf([chk('not_run', false)], [iss('minor')], 90)).toBe('accept');
  });

  it('эталон: бесплатные проверки + имитация ИИ → принять; кадры из выборки, повтор — из кеша бесплатно', async () => {
    const vision = new FakeVisionReviewer({ scores: good });
    const o = { env: aiEnv, vision, recognizer: (a: Activity): Recognizer => new SimulatedRecognizer(ep, a) };
    const r = await run('ok.mp4', o);
    expect(r.verdict).toBe('accept');
    expect(r.score).toBe(88);
    expect(vision.calls).toHaveLength(1);
    expect(vision.calls[0]!.frames.length).toBeGreaterThan(5);
    expect(vision.calls[0]!.frames.every((x) => x.jpg.endsWith('.jpg'))).toBe(true);
    expect(r.notes.join(' ')).toMatch(/выборки, а не непрерывное видео/);
    expect(r.checks.find((c) => c.id === 'intonation')).toMatchObject({ status: 'not_run' });
    const again = await run('ok.mp4', o);
    expect(again.costRub).toBe(0);
    expect(again.notes.at(-1)).toMatch(/из кеша/);
    expect(vision.calls).toHaveLength(1);
  }, 180_000);

  it('CF-06.3: некорректный ответ ИИ-редактора не считается успешной проверкой', async () => {
    const bad: VisionReviewer = { name: 'bad', estimateRub: () => 0, review: async () => { throw new VisionResponseError('ответ неполный', 0.3); } };
    const r = await run('ok.mp4', { env: aiEnv, vision: bad, recognizer: (a: Activity): Recognizer => new SimulatedRecognizer(ep, a), cacheDir: f('cache-bad') });
    expect(r.verdict).not.toBe('accept');
    expect(r.checks.find((c) => c.id === 'vision')).toMatchObject({ status: 'failed', mandatory: true });
    expect(r.score).toBeUndefined();
    expect(r.costRub).toBeGreaterThanOrEqual(0.3);
  }, 180_000);

  it('критическая техническая ошибка — платный ИИ-анализ не запускается', async () => {
    const vision = new FakeVisionReviewer({ scores: good });
    const r = await run('novoice.mp4', { env: aiEnv, vision });
    expect(r.verdict).toBe('blocked');
    expect(vision.calls).toHaveLength(0);
    expect(r.checks.find((c) => c.id === 'vision')).toMatchObject({ status: 'skipped' });
    expect(r.rework.voice.length).toBeGreaterThan(0);
    expect(autoReworkPlan(r)).toMatchObject({ executable: false });
  }, 180_000);

  it('неизвестная цена не считается нулевой: ИИ не запускается, вердикт «не завершена»', async () => {
    const vision = new FakeVisionReviewer({ scores: good });
    vision.estimateRub = () => NaN;
    const r = await run('ok.mp4', { env: aiEnv, vision, cacheDir: f('cache-nan') });
    expect(vision.calls).toHaveLength(0);
    expect(r.checks.find((c) => c.id === 'vision')).toMatchObject({ status: 'not_run' });
    expect(r.verdict).toBe('incomplete');
  }, 180_000);

  it('после настройки тарифа завершает QC для того же файла и повторно не распознаёт речь', async () => {
    const vision = new FakeVisionReviewer({ scores: good });
    vision.estimateRub = () => NaN;
    let asrCalls = 0;
    const recognizer = (a: Activity): Recognizer => {
      const fake = new SimulatedRecognizer(ep, a);
      return { name: fake.name, estimateRub: () => 0, transcribe: async () => { asrCalls++; return fake.transcribe(); } };
    };
    const options = { env: aiEnv, vision, recognizer, cacheDir: f('cache-activate') };
    expect((await run('ok.mp4', options)).verdict).toBe('incomplete');
    vision.estimateRub = () => 0;
    expect((await run('ok.mp4', options)).verdict).toBe('accept');
    expect(asrCalls).toBe(1);
    expect(vision.calls).toHaveLength(1);
  }, 180_000);

  it('оценка дороже бюджета проверки — ИИ не запускается', async () => {
    const vision = new FakeVisionReviewer({ scores: good });
    vision.estimateRub = () => 5;
    const r = await run('ok.mp4', { env: aiEnv, vision, cacheDir: f('cache-budget') });
    expect(vision.calls).toHaveLength(0);
    expect(r.checks.find((c) => c.id === 'vision')?.reason).toMatch(/больше остатка бюджета/);
  }, 180_000);

  it('ИИ выключен по умолчанию: бесплатные проверки без оплаты, без ложного «принято»', async () => {
    const r = await run('ok.mp4', { vision: new FakeVisionReviewer({ scores: good }), cacheDir: f('cache-off') });
    expect(r.costRub).toBe(0);
    expect(r.verdict).toBe('incomplete');
    expect(r.checks.find((c) => c.id === 'vision')?.reason).toMatch(/QC_AI_ENABLED/);
  }, 180_000);
});

describe('CF-03.4: выборка кадров, прогноз, Telegram', () => {
  it('кадры: первые 3 с, финал с призывом, сцены, подозрительные эпизоды; не больше лимита', () => {
    const t = sampleTimes(ep, dur, [{ start: 20, end: 24 }], 24);
    expect(t.length).toBeLessThanOrEqual(24);
    expect(t.filter((x) => x.t < 3).length).toBe(3);
    expect(t.some((x) => x.reason === 'финал с призывом')).toBe(true);
    expect(t.some((x) => x.reason === 'неподвижный эпизод')).toBe(true);
  });

  it('прогноз: выключено — 0; неизвестный тариф — помечен и не нулевой; известный — ≤ потолка', () => {
    expect(qcForecast(baseEnv, 60)).toMatchObject({ rub: 0, ai: false });
    const unk = qcForecast(parseEnv({ CF_DATA_DIR: tmp, QC_AI_ENABLED: 'true', QC_VISION_CONFIRMED: 'true', QC_ASR_PROVIDER: 'openai' }), 60);
    expect(unk.unknown).toEqual(expect.arrayContaining(['QC_IMAGE_INPUT_TOKENS', 'QC_ASR_USD_PER_MIN']));
    const known = qcForecast(parseEnv({ CF_DATA_DIR: tmp, USD_RUB_RATE: '100', QC_AI_ENABLED: 'true', QC_VISION_CONFIRMED: 'true', QC_IMAGE_INPUT_TOKENS: '85', QC_ASR_PROVIDER: 'openai', QC_ASR_MODEL: 'whisper-1', OPENAI_API_KEY: FAKE.openai, QC_ASR_USD_PER_MIN: '0.006', OPENAI_MODEL_QC: 'gpt-6-luna', QC_BUDGET_RUB: '3' }), 60);
    expect(known.unknown).toEqual([]);
    expect(known.asrRub).toBeCloseTo(0.6, 2);
    expect(known.rub).toBeLessThanOrEqual(3);
  });

  it('подпись ≤ 250 символов: «готов + качество + расходы» или «требуется доработка + N проблем»', async () => {
    const r = await run('cut.mp4');
    const s = summarize(r, '/x.json');
    const bad = qcCaption(s, 0.55, '«Почему после внедрения ИИ работы стало больше»');
    expect(bad).toMatch(/^⚠️ Требуется доработка/);
    expect(bad).toMatch(/Найден[аоы] \d+ проблем/);
    const ok = qcCaption({ ...s, verdict: 'accept', score: 92, critical: 0, major: 0 }, 1.8, '«Ролик»');
    expect(ok).toBe('✅ Мультфильм готов: «Ролик»\nКачество: 92/100 · Расходы: 1,80 ₽');
    for (const c of [bad, ok]) expect(visibleLength(c)).toBeLessThanOrEqual(NOTICE_MAX);
    const d = qcDetails(r);
    expect(d).toMatch(/Что исправить/);
    expect(d).toMatch(/0:5\d\.\d/);
    expect(d).toMatch(/не прогноз просмотров/);
  }, 180_000);
});
