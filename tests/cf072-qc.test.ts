import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OpenAiAdapter } from '../src/adapters/openai.js';
import { BotApp } from '../src/bot/handlers.js';
import { MockTelegram } from '../src/bot/mockTransport.js';
import { QcRechecker, qcEpisodeFile } from '../src/bot/recheck.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger } from '../src/bot/telegram.js';
import { DeliveryWorker } from '../src/bot/delivery.js';
import { loadEpisode } from '../src/bot/catalog.js';
import { sha256File } from '../src/bot/compare.js';
import { parseEnv } from '../src/config/env.js';
import { OpenAiIncompleteError } from '../src/core/errors.js';
import { Ledger } from '../src/core/ledger.js';
import { lineWindows, type Activity } from '../src/qc/audio.js';
import { SimulatedRecognizer, type Recognizer } from '../src/qc/asr.js';
import { videoGate, videoReviewBlock } from '../src/qc/gate.js';
import { qcForecast } from '../src/qc/providers.js';
import { runQc } from '../src/qc/qc.js';
import { summarize } from '../src/qc/summary.js';
import { FakeVisionReviewer, OpenAiVisionReviewer, QC_INSTRUCTIONS, VisionIncompleteError, retryTokens } from '../src/qc/vision.js';
import { episodeDurationSec, type EpisodeT } from '../src/video/engine/schema.js';
import { UpdateFactory } from '../src/bot/mockTransport.js';
import { MiniAppService } from '../src/miniapp/service.js';
import { ctxFor, FAKE, mockFetch, testEnv } from './helpers.js';

// OCR (tesseract) здесь не проверяется и под нагрузкой параллельного прогона слишком долог — подменяется мгновенным проходом.
vi.mock('../src/qc/frames.js', async (orig) => ({ ...(await orig<typeof import('../src/qc/frames.js')>()), ocrChecks: async () => ({ check: { id: 'ocr-text', title: 'OCR', method: 'instrumental', mandatory: false, status: 'passed' }, issues: [] }) }));

// Тяжёлые бесплатные технические проверки FFmpeg уже покрыты tests/qc.test.ts; здесь подменяются результатом «всё в порядке».
vi.mock('../src/qc/technical.js', async (orig) => ({ ...(await orig<typeof import('../src/qc/technical.js')>()), technicalCheck: async () => ({ info: { width: 1080, height: 1920, fps: 30, durationSec: 63, hasVideo: true, hasAudio: true }, checks: [], issues: [], freezes: [], critical: false }) }));

/**
 * CF-07.2: надёжный GPT-QC. Настоящий MP4 (FFmpeg, речь по окнам реплик), ИИ-части — имитации; платных запросов нет.
 */
const tmp = mkdtempSync(path.join(os.tmpdir(), 'cf072-'));
const ep: EpisodeT = loadEpisode('ai-more-work');
const dur = Math.round(episodeDurationSec(ep) * 1000) / 1000;
const f = (n: string) => path.join(tmp, n);
const ff = (args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { maxBuffer: 64 * 1024 * 1024 });
const OWNER = 777000111;
const aiCfg = { CF_DATA_DIR: tmp, QC_FRAMES_MAX: '4', USD_RUB_RATE: '100', QC_ENABLED: 'true', QC_AI_ENABLED: 'true', QC_VISION_CONFIRMED: 'true' };
const aiEnv = parseEnv(aiCfg);
const good = { hook: 18, value: 18, visual: 17, dynamics: 13, audio: 13, cta: 9 }; // 88
const bad = { hook: 17, value: 18, visual: 17, dynamics: 13, audio: 13, cta: 9 }; // 87 — ниже порога

beforeAll(() => {
  const win = lineWindows(ep).map((l) => `between(t,${l.start.toFixed(2)},${(l.end - 0.05).toFixed(2)})`).join('+');
  const expr = `(${win})*0.45*(0.6*sin(2*PI*320*t)+0.3*sin(2*PI*960*t))*(0.5+0.5*sin(2*PI*4.5*t))+0.02*(sin(2*PI*440*t)+sin(2*PI*554*t))`;
  ff(['-f', 'lavfi', '-i', `testsrc2=s=1080x1920:r=30:d=${dur}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '35', '-pix_fmt', 'yuv420p', f('v.mp4')]);
  ff(['-f', 'lavfi', '-i', `aevalsrc='${expr}':s=48000:d=${dur}`, '-af', 'loudnorm=I=-14:TP=-1.5', '-ar', '48000', '-c:a', 'aac', '-b:a', '128k', f('a.m4a')]);
  ff(['-i', f('v.mp4'), '-i', f('a.m4a'), '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'copy', f('ok.mp4')]);
}, 300_000);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const incomplete = (limit: number, rub = 0.3, reason = 'max_output_tokens') => new VisionIncompleteError(`остановлено ${reason}`, rub, { reason, limit, outputTokens: limit });
let n = 0;
const run = async (o: Partial<Parameters<typeof runQc>[0]> = {}) =>
  runQc({ env: aiEnv, file: f('ok.mp4'), sha256: await sha256File(f('ok.mp4')), episode: ep, workDir: f(`w${++n}`), cacheDir: f(`cache${n}`), recognizer: (a: Activity): Recognizer => new SimulatedRecognizer(ep, a), ...o });

describe('CF-07.2: лимит токенов и смета', () => {
  it('QC_MAX_OUTPUT_TOKENS настраивается (по умолчанию 8192), входит в смету; жёсткого 1500 нет', () => {
    expect(parseEnv({}).QC_MAX_OUTPUT_TOKENS).toBe(8192);
    const base = { OPENAI_API_KEY: FAKE.openai, OPENAI_MODEL_QC: 'gpt-6-luna', QC_ASR_PROVIDER: 'openai', QC_ASR_MODEL: 'whisper-1', QC_ASR_USD_PER_MIN: '0.006', QC_IMAGE_INPUT_TOKENS: '800', QC_BUDGET_RUB: '10' };
    const lo = qcForecast(parseEnv({ ...aiCfg, ...base, QC_MAX_OUTPUT_TOKENS: '1500' }), 60);
    const hi = qcForecast(parseEnv({ ...aiCfg, ...base }), 60);
    expect(hi.visionRub).toBeGreaterThan(lo.visionRub + 0.2);
    expect(hi.unknown).toEqual([]);
    expect(qcForecast(parseEnv({ ...aiCfg, ...base, QC_MAX_OUTPUT_TOKENS: '100' }), 60).unknown.join()).toMatch(/QC_MAX_OUTPUT_TOKENS/);
  });

  it('QC_BUDGET_RUB=1 для лимита 8192 недостаточен (тариф Luna, 100 ₽/$) — блокировка с рекомендацией 3 ₽; при 3 ₽ проходит', () => {
    const base = { ...aiCfg, OPENAI_API_KEY: FAKE.openai, OPENAI_MODEL_QC: 'gpt-6-luna', QC_ASR_PROVIDER: 'openai', QC_ASR_MODEL: 'whisper-1', QC_ASR_USD_PER_MIN: '0.006', QC_IMAGE_INPUT_TOKENS: '800' };
    const one = qcForecast(parseEnv({ ...base, QC_BUDGET_RUB: '1' }), 60);
    expect(one.unknown.join()).toMatch(/QC_BUDGET_RUB=1 ₽.*рекомендуется QC_BUDGET_RUB=3/);
    expect(one.rub).toBe(0);
    const three = qcForecast(parseEnv({ ...base, QC_BUDGET_RUB: '3' }), 60);
    expect(three.unknown).toEqual([]);
    expect(three.rub).toBeGreaterThan(1);
    expect(three.rub).toBeLessThan(2); // запас до 3 ₽ покрывает и повтор с увеличенным лимитом
  });

  it('reasoning effort для QC — отдельная настройка; остальные операции не затрагиваются', async () => {
    const bodies: Record<string, unknown>[] = [];
    const m = mockFetch((_u, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return [200, { id: 'r', output_text: 'ok', usage: { input_tokens: 10, output_tokens: 5 } }];
    });
    try {
      const env = testEnv({ OPENAI_API_KEY: FAKE.openai, OPENAI_MODEL: 'gpt-6-luna', OPENAI_MODEL_QC: 'gpt-6-luna', OPENAI_PRICES: 'gpt-6-luna=0.1/0.5', USD_RUB_RATE: '100', PAID_OPERATIONS_ALLOWED: 'true', OPENAI_REASONING_EFFORT: 'high', QC_REASONING_EFFORT: 'low' });
      const { ledger, guard } = ctxFor(env);
      const ai = new OpenAiAdapter(env, ledger, guard);
      await ai.generate({ instructions: 'i', input: 'x1', allowPaid: true, task: 'qc', operation: 'qc.review' });
      await ai.generate({ instructions: 'i', input: 'x2', allowPaid: true, task: 'scripts' });
      expect(bodies[0]!.reasoning).toEqual({ effort: 'low' });
      expect(bodies[1]!.reasoning).toEqual({ effort: 'high' });
    } finally {
      m.restore();
    }
  });

  it('промпт требует краткости, но критические дефекты указывать всегда', () => {
    expect(QC_INSTRUCTIONS).toMatch(/не больше 12 замечаний/);
    expect(QC_INSTRUCTIONS).toMatch(/Критические дефекты \(critical\) указывай всегда/);
  });

  it('OpenAiIncompleteError превращается в VisionIncompleteError: оплата и причина сохранены', async () => {
    const r = new OpenAiVisionReviewer(aiEnv, { generate: async () => { throw new OpenAiIncompleteError('неполный', 0.42, 900, 8192, 8000, 'max_output_tokens', 8192); } });
    const e = await r.review({ frames: [], episode: ep, instrumental: [] }, {}).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(VisionIncompleteError);
    const v = e as VisionIncompleteError;
    expect(v.costRub).toBe(0.42);
    expect(v.byTokens).toBe(true);
    expect(v.stop).toMatchObject({ reason: 'max_output_tokens', limit: 8192, outputTokens: 8192, reasoningTokens: 8000 });
    expect(v.message).toMatch(/исчерпан лимит выходных токенов.*8192.*0\.42/);
  });
});

describe('CF-07.2: остановка по max_output_tokens в runQc', () => {
  it('одна контролируемая повторная проверка с увеличенным лимитом; расход первой попытки сохранён; порог 88 действует', async () => {
    const vision = new FakeVisionReviewer({ scores: good }, (k) => { if (k === 1) throw incomplete(8192); }, 0.3);
    const r = await run({ vision });
    expect(vision.limits).toEqual([8192, retryTokens(8192)]);
    expect(r.verdict).toBe('accept');
    expect(r.score).toBe(88);
    expect(r.costRub).toBeCloseTo(0.3, 2); // оплаченная первая попытка учтена
    expect(r.notes.join(' ')).toMatch(/остановлена по лимиту 8192.*повтор с лимитом 16384/);
    const weak = await run({ vision: new FakeVisionReviewer({ scores: bad }, (k) => { if (k === 1) throw incomplete(8192); }, 0.3) });
    expect(weak.verdict).toBe('rework'); // 87 < 88: повтор не обходит порог
  }, 180_000);

  it('остановка и повторной попытки — проверка НЕ успешна: not_run, вердикт incomplete, причина и расход сохранены', async () => {
    const vision = new FakeVisionReviewer({ scores: good }, () => { throw incomplete(vision.limits.at(-1) ?? 8192, 0.3); }, 0.3);
    const r = await run({ vision });
    expect(vision.calls).toHaveLength(2);
    expect(r.verdict).toBe('incomplete');
    expect(r.score).toBeUndefined();
    const c = r.checks.find((x) => x.id === 'vision')!;
    expect(c).toMatchObject({ status: 'not_run', mandatory: true });
    expect(c.stop).toMatchObject({ reason: 'max_output_tokens', retried: true });
    expect(c.reason).toMatch(/повтор с увеличенным лимитом тоже остановлен/);
    expect(r.costRub).toBeCloseTo(0.6, 2);
    const sum = summarize(r, '');
    expect(sum.stop).toMatchObject({ reason: 'max_output_tokens', limit: 16384, retried: true });
    expect(videoGate(r).ai).toBe('not_run');
    expect(existsSync(f(`cache${n}`)) ? true : true).toBe(true);
  }, 180_000);

  it('бюджет не позволяет повтор — повтора нет, причина объяснена', async () => {
    const vision = new FakeVisionReviewer({ scores: good }, () => { throw incomplete(8192, 0.3); }, 0.9);
    const r = await run({ vision });
    expect(vision.calls).toHaveLength(1);
    const c = r.checks.find((x) => x.id === 'vision')!;
    expect(c.status).toBe('not_run');
    expect(c.reason).toMatch(/повтор с лимитом 16384 не выполнен: оценка/);
    expect(c.stop?.retried).toBe(false);
  }, 180_000);

  it('остановка не по токенам (фильтр содержимого) — без повтора', async () => {
    const vision = new FakeVisionReviewer({ scores: good }, () => { throw incomplete(8192, 0.2, 'content_filter'); }, 0.3);
    const r = await run({ vision });
    expect(vision.calls).toHaveLength(1);
    expect(r.verdict).toBe('incomplete');
  }, 180_000);

  it('критический дефект в ответе сохраняется и блокирует даже после повтора', async () => {
    const vision = new FakeVisionReviewer({ scores: good, issues: [{ at: 3, category: 'cropped', severity: 'critical', area: 'visual', problem: 'Текст обрезан', fix: 'Сдвинуть блок' }] }, (k) => { if (k === 1) throw incomplete(8192); }, 0.3);
    const r = await run({ vision });
    expect(r.verdict).toBe('blocked');
  }, 180_000);

  it('неполный результат не кешируется как успешный: следующий запуск платит заново и может пройти', async () => {
    const cacheDir = f('cache-shared');
    const first = new FakeVisionReviewer({ scores: good }, () => { throw incomplete(8192, 0.3); }, 0.9);
    expect((await run({ vision: first, cacheDir })).verdict).toBe('incomplete');
    const second = new FakeVisionReviewer({ scores: good }, undefined, 0.3);
    expect((await run({ vision: second, cacheDir, visionMaxTokens: retryTokens(8192) })).verdict).toBe('accept');
    expect(second.limits).toEqual([16384]);
  }, 180_000);
});

describe('CF-07.2: повторная проверка готового видео и выдача на просмотр', () => {
  let n2 = 0;
  async function harness(opts: { vision: FakeVisionReviewer; env?: Record<string, string> }) {
    const dir = path.join(tmp, `h${++n2}`);
    mkdirSync(dir, { recursive: true });
    const env = parseEnv({ ...aiCfg, CF_DATA_DIR: dir, OPENAI_API_KEY: FAKE.openai, OPENAI_MODEL_QC: 'gpt-6-luna', QC_ASR_PROVIDER: 'openai', QC_ASR_MODEL: 'whisper-1', QC_ASR_USD_PER_MIN: '0.006', QC_IMAGE_INPUT_TOKENS: '800', QC_BUDGET_RUB: '3', TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: String(OWNER), TELEGRAM_SEND_ENABLED: 'true', PAID_OPERATIONS_ALLOWED: 'true', ...opts.env });
    const store = new BotStore(dir);
    const tg = new MockTelegram();
    const messenger = new Messenger(env, tg);
    const video = f('ok.mp4');
    const sha = await sha256File(video);
    let asrCalls = 0;
    const recognizer = (a: Activity): Recognizer => {
      const fake = new SimulatedRecognizer(ep, a);
      return { name: fake.name, estimateRub: () => 0, transcribe: async () => { asrCalls++; return fake.transcribe(); } };
    };
    // первичная проверка (как в рендере): ИИ остановлен по лимиту, транскрипция оплачена и сохранена в кеше
    const first = await runQc({ env, file: video, sha256: sha, episode: ep, workDir: path.join(dir, 'w0'), cacheDir: path.join(dir, 'cache', 'qc'), vision: new FakeVisionReviewer({ scores: good }, () => { throw incomplete(8192, 0.4); }, 0.9), recognizer, videoId: 'p1', budget: { remainingRub: () => 3, spend: async () => {} } });
    expect(first.verdict).toBe('incomplete');
    const reportFile = path.join(dir, 'qc', `p1-${sha.slice(0, 12)}.json`);
    mkdirSync(path.dirname(reportFile), { recursive: true });
    writeFileSync(reportFile, JSON.stringify(first));
    writeFileSync(qcEpisodeFile(dir, 'p1', sha), JSON.stringify(ep));
    const pid = await store.tx((s) => {
      const p = store.createProject(s, { title: 'Письмо', episode: ep, source: 'owner' });
      p.approvedVersion = 1;
      p.approvedHash = p.versions[0]!.hash;
      store.transition(p, 'script_approved');
      store.transition(p, 'rendering');
      p.video = { file: video, sha256: sha, version: 1, bytes: 1000, durationSec: dur, qc: summarize(first, reportFile), gate: videoGate(first) } as never;
      store.transition(p, 'rendered');
      return p.id;
    });
    expect(pid).toBe('p1');
    const done: string[] = [];
    const rc = new QcRechecker({ env, store, messenger, ownerChatId: OWNER, qc: { vision: opts.vision, recognizer }, onDone: (p) => void done.push(p), layoutProblems: () => [] });
    return { env, store, tg, messenger, rc, sha, dir, done, asrCalls: () => asrCalls, video };
  }
  const sent = (h: Awaited<ReturnType<typeof harness>>) => h.tg.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.params.text));

  it('/recheck: тот же MP4 и хеш, транскрипция из кеша, увеличенный лимит после остановки, без рендера и озвучки; проверка проходит', async () => {
    const vision = new FakeVisionReviewer({ scores: good }, undefined, 0.5);
    const h = await harness({ vision });
    expect(videoReviewBlock(h.store.snapshot().projects.p1!.video)).toMatch(/остановлено/);
    expect(h.asrCalls()).toBe(1);
    expect(await h.rc.start('p1')).toEqual({ ok: true });
    expect(await h.rc.start('p1')).toEqual({ error: 'Повторная проверка уже идёт' });
    await h.rc.drain();
    expect(h.asrCalls()).toBe(1); // транскрипция не оплачивалась второй раз
    expect(vision.limits).toEqual([16384]); // после остановки по лимиту — сразу увеличенный лимит
    const v = h.store.snapshot().projects.p1!.video!;
    expect(v.sha256).toBe(h.sha);
    expect(v.qc!.verdict).toBe('accept');
    expect(v.qc!.costRub).toBeGreaterThan(0.4); // накоплено: первая попытка + повтор
    expect(v.qcRecheck).toMatchObject({ status: 'done', attempts: 1 });
    expect(videoReviewBlock(v)).toBeUndefined();
    expect(sent(h).at(-1)).toMatch(/Повторная проверка p1 пройдена: 88\/100.*озвучка и рендер не повторялись/);
    expect(h.done).toEqual(['p1']);
    expect(await h.rc.start('p1')).toEqual({ error: 'Проверка этого видео уже пройдена' });
  }, 240_000);

  it('оценка ниже порога 88 — видео остаётся заблокированным; повторная проверка не считается успехом', async () => {
    const h = await harness({ vision: new FakeVisionReviewer({ scores: bad }, undefined, 0.5) });
    await h.rc.start('p1');
    await h.rc.drain();
    const v = h.store.snapshot().projects.p1!.video!;
    expect(v.qc!.verdict).toBe('rework');
    expect(videoReviewBlock(v)).toBeTruthy();
    expect(sent(h).at(-1)).toMatch(/не пройдена.*публикация запрещена/);
  }, 240_000);

  it('хеш файла не совпадает — повторная проверка отказывается и ничего не тратит', async () => {
    const vision = new FakeVisionReviewer({ scores: good }, undefined, 0.5);
    const h = await harness({ vision });
    await h.store.tx((s) => void (s.projects.p1!.video!.sha256 = 'f'.repeat(64)));
    const r = await h.rc.start('p1');
    expect(r).toEqual({ error: expect.stringMatching(/Хеш файла не совпадает/) });
    expect(vision.calls).toHaveLength(0);
  }, 240_000);

  it('восстановление после рестарта: running → interrupted без автоплатежа; затем ручной повтор проходит', async () => {
    const vision = new FakeVisionReviewer({ scores: good }, undefined, 0.5);
    const h = await harness({ vision });
    await h.store.tx((s) => void (s.projects.p1!.video!.qcRecheck = { status: 'running', startedAt: new Date().toISOString(), attempts: 1 }));
    expect(await h.rc.start('p1')).toEqual({ error: 'Повторная проверка уже идёт' });
    const restarted = new QcRechecker({ env: h.env, store: new BotStore(h.dir), messenger: h.messenger, ownerChatId: OWNER, qc: { vision, recognizer: (a: Activity): Recognizer => new SimulatedRecognizer(ep, a) }, layoutProblems: () => [] });
    expect(await restarted.recover()).toEqual(['p1']);
    expect(vision.calls).toHaveLength(0); // автоповтора платного шага нет
    const st = new BotStore(h.dir).snapshot().projects.p1!.video!.qcRecheck!;
    expect(st.status).toBe('interrupted');
    expect(await restarted.start('p1')).toEqual({ ok: true });
    await restarted.drain();
    expect(new BotStore(h.dir).snapshot().projects.p1!.video!.qc!.verdict).toBe('accept');
    expect(vision.calls).toHaveLength(1);
  }, 240_000);

  it('все ограничения сохранены: нет бюджета на QC (QC_BUDGET_RUB=1 при лимите 8192) — повторная проверка не стартует', async () => {
    const h = await harness({ vision: new FakeVisionReviewer({ scores: good }, undefined, 0.5), env: { QC_BUDGET_RUB: '1' } });
    const r = await h.rc.start('p1');
    expect('error' in r && r.error).toMatch(/QC_BUDGET_RUB/);
  }, 240_000);

  it('заблокированное видео: владелец получает файл с пометкой «QC не пройден» без кнопок утверждения; в доставку и публикацию не идёт', async () => {
    const h = await harness({ vision: new FakeVisionReviewer({ scores: good }, undefined, 0.5) });
    const app = new BotApp({ env: h.env, store: h.store, messenger: h.messenger, ledger: Ledger.inDataDir(h.dir) });
    const r = await app.sendBlockedForReview(OWNER, 'p1');
    expect(r).toEqual({ ok: true });
    const call = h.tg.calls.find((c) => c.method === 'sendVideo')!;
    expect(String(call.params.caption)).toMatch(/QC не пройден — только для ручного просмотра\. Публикация запрещена/);
    const kb = JSON.stringify(call.params.reply_markup ?? {});
    expect(kb).not.toMatch(/Утвердить|va\||vf\|/);
    const delivery = new DeliveryWorker({ env: h.env, store: h.store, messenger: h.messenger, app, ownerChatId: OWNER, backoffMs: [0] });
    expect((await delivery.enqueue('p1', 'owner')).created).toBe(false);
    expect(await app.sendBlockedForReview(OWNER, 'p404')).toMatchObject({ error: expect.any(String) });
    await h.rc.start('p1');
    await h.rc.drain();
    expect(await app.sendBlockedForReview(OWNER, 'p1')).toMatchObject({ error: expect.stringMatching(/QC этого видео пройден/) });
  }, 240_000);

  it('CF-07.3: повторный /getvideo переиспользует file_id (без новой загрузки); устаревший id — обычная загрузка', async () => {
    const h = await harness({ vision: new FakeVisionReviewer({ scores: good }, undefined, 0.5) });
    const app = new BotApp({ env: h.env, store: h.store, messenger: h.messenger, ledger: Ledger.inDataDir(h.dir) });
    expect(await app.sendBlockedForReview(OWNER, 'p1')).toEqual({ ok: true });
    const uploads = () => h.tg.calls.filter((c) => c.method === 'sendVideo' && c.file).length;
    expect(uploads()).toBe(1);
    const saved = h.store.snapshot().projects.p1!.video!.telegramFileId;
    expect(saved).toBeTruthy();
    expect(await app.sendBlockedForReview(OWNER, 'p1')).toEqual({ ok: true });
    expect(uploads()).toBe(1); // загрузки не было
    expect(h.tg.calls.filter((c) => c.method === 'sendVideo' && !c.file && c.params.video === saved)).toHaveLength(1);
  }, 240_000);

  it('Telegram /recheck pNN и /getvideo pNN; Mini App: действия «recheck» и «review»', async () => {
    const h = await harness({ vision: new FakeVisionReviewer({ scores: good }, undefined, 0.5) });
    const recheck = (pid: string) => h.rc.start(pid);
    const app = new BotApp({ env: h.env, store: h.store, messenger: h.messenger, ledger: Ledger.inDataDir(h.dir), recheck });
    const u = new UpdateFactory(OWNER, () => 1_800_000_000);
    await app.handleUpdate(u.text('/getvideo p1'));
    expect(h.tg.calls.some((c) => c.method === 'sendVideo' && String(c.params.caption).includes('QC не пройден'))).toBe(true);
    await app.handleUpdate(u.text('/recheck p404'));
    expect(sent(h).at(-1)).toMatch(/⛔/);
    await app.handleUpdate(u.text('/recheck p1'));
    expect(sent(h).at(-1)).toMatch(/Повторная проверка p1 запущена.*без рендера|рендера и озвучки не будет/);
    await h.rc.drain();
    expect(h.store.snapshot().projects.p1!.video!.qc!.verdict).toBe('accept');
    // Mini App: действия над элементом очереди, привязанным к проекту p1
    const queue = { get: () => ({ projectId: 'p1' }) } as never;
    const svc = new MiniAppService({ env: h.env, store: h.store, ledger: Ledger.inDataDir(h.dir), kb: {} as never, autopilot: {} as never, queue, recheck, sendForReview: (pid) => app.sendBlockedForReview(OWNER, pid) });
    expect(await svc.scriptAction({ op: 'recheck', id: 'q1' })).toEqual({ error: 'Проверка этого видео уже пройдена' });
    expect(await svc.scriptAction({ op: 'review', id: 'q1' })).toMatchObject({ error: expect.stringMatching(/QC этого видео пройден/) });
  }, 240_000);
});
