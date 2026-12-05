import { mockPassedReview, passedReview } from './visualQaFixture.js';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Ledger } from '../src/core/ledger.js';
import { DeliveryWorker, recoverDeliveries } from '../src/bot/delivery.js';
import { BotApp, MENU } from '../src/bot/handlers.js';
import { MockTelegram, UpdateFactory } from '../src/bot/mockTransport.js';
import { BotStore } from '../src/bot/store.js';
import { type FileUpload, HttpTelegramTransport, Messenger, type TgMessage, TelegramUploadError } from '../src/bot/telegram.js';
import { type RenderFn, RenderWorker } from '../src/bot/worker.js';
import { loadEpisode } from '../src/bot/catalog.js';
import type { RenderOutcome } from '../src/video/renderRunner.js';
import { FAKE, testEnv, tmpDir } from './helpers.js';

const OWNER = 777000111;
const outcome = (file: string): RenderOutcome => ({ file, ms: 1, frames: 1072, segments: 4, reusedSegments: 0, peakGroupRss: 0, peakCgroupUsage: 0, peakCgroupWorkingSet: 0, leftoverProcesses: 0, bundleMs: 0, browserMs: 0 });
const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(dir?: string) {
  const env = testEnv({ QC_ENABLED: 'true', TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: String(OWNER), TELEGRAM_SEND_ENABLED: 'true', ...(dir ? { CF_DATA_DIR: dir } : {}) });
  const tg = new MockTelegram();
  const store = new BotStore(env.CF_DATA_DIR);
  const messenger = new Messenger(env, tg);
  const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
  const renders: string[] = [];
  const render: RenderFn = async ({ out }) => {
    await new Promise((r) => setTimeout(r, 5));
    writeFileSync(out, `mp4-${renders.length}-${out}`);
    renders.push(out);
    return outcome(out);
  };
  const deps: ConstructorParameters<typeof BotApp>[0] = { env, store, messenger, ledger, onJobQueued: () => void worker.wake() };
  const app = new BotApp(deps);
  const delivery = new DeliveryWorker({ env, store, messenger, app, ownerChatId: OWNER, backoffMs: [0, 0, 0] });
  deps.delivery = delivery;
  const worker = new RenderWorker({ env, store, messenger, app, delivery, render, ownerChatId: OWNER, progressIntervalMs: 0 });
  mockPassedReview(worker);
  return { env, tg, store, app, delivery, worker, renders, u: new UpdateFactory(OWNER) };
}

/** Четыре утверждённых мультфильма с рендером в очереди (как после «Утвердить все» в пакете). */
async function approveFour(s: ReturnType<typeof setup>) {
  const ep = loadEpisode('tasks-200');
  return s.store.tx((st) =>
    [0, 1, 2, 3].map((i) => {
      const p = s.store.createProject(st, { title: `Мультфильм ${i + 1}`, episode: { ...ep, id: `ep${i}`, title: `Мультфильм ${i + 1}` }, source: 'openai' });
      s.store.transition(p, 'script_approved');
      p.approvedVersion = 1;
      p.approvedHash = p.versions[0]!.hash;
      s.store.enqueue(st, { kind: 'render', projectId: p.id, version: 1, scriptHash: p.approvedHash, paid: false });
      return p.id;
    }),
  );
}

/** Управляемая загрузка: первая отправка «висит», пока её не отпустят. */
function hangFirstUpload(tg: MockTelegram) {
  const orig = tg.upload.bind(tg);
  let release: ((e?: Error) => void) | undefined;
  let first = true;
  tg.upload = async (req: FileUpload): Promise<TgMessage> => {
    if (first) {
      first = false;
      await new Promise<void>((resolve, reject) => (release = (e) => (e ? reject(e) : resolve())));
    }
    return orig(req);
  };
  return { release: (e?: Error) => release?.(e) };
}

describe('очередь доставки отдельно от производства', () => {
  it('четыре мультфильма рендерятся подряд, пока первая отправка висит; тайм-аут первой не блокирует остальные', async () => {
    const s = setup();
    const ids = await approveFour(s);
    const hang = hangFirstUpload(s.tg);
    await s.worker.wake();
    await s.worker.drain();
    // все четыре рендера готовы, хотя первая доставка ещё «отправляется»
    expect(s.renders).toHaveLength(4);
    const st = s.store.snapshot();
    expect(ids.map((id) => st.projects[id]!.status)).toEqual(['rendered', 'rendered', 'rendered', 'rendered']);
    const byProject = (id: string) => Object.values(s.store.snapshot().deliveries!).find((d) => d.projectId === id)!;
    expect(byProject(ids[0]!).status).toBe('sending');
    expect(ids.slice(1).map((id) => byProject(id).status)).toEqual(['queued', 'queued', 'queued']);
    // первая отправка обрывается тайм-аутом (AbortError) — исход неизвестен, остальные доставляются
    hang.release(new TelegramUploadError('telegram.sendVideo: тайм-аут 600 с (AbortError)', 'uncertain', { method: 'sendVideo', bytes: 11e6, ms: 600000, timeoutMs: 600000, errorName: 'AbortError' }));
    await s.delivery.drain();
    expect(byProject(ids[0]!).status).toBe('unknown');
    expect(ids.slice(1).map((id) => byProject(id).status)).toEqual(['delivered', 'delivered', 'delivered']);
    expect(s.tg.calls.filter((c) => c.method === 'sendVideo')).toHaveLength(3);
    expect(s.renders).toHaveLength(4);
  });

  it('перезапуск сохраняет очередь: «отправляется» → «неизвестно», «в очереди» доставляется новым процессом', async () => {
    const s = setup();
    const ids = await approveFour(s);
    hangFirstUpload(s.tg);
    await s.worker.wake();
    await s.worker.drain();
    // «перезапуск»: новый процесс читает state.json с Volume
    const s2 = setup(s.env.CF_DATA_DIR);
    const unknown = await s2.store.tx((st) => recoverDeliveries(st, new Date().toISOString(), () => ++st.seq));
    expect(unknown.map((d) => d.projectId)).toEqual([ids[0]]);
    await s2.delivery.wake();
    await s2.delivery.drain();
    const d2 = Object.values(s2.store.snapshot().deliveries!);
    expect(d2.filter((d) => d.status === 'delivered').map((d) => d.projectId).sort()).toEqual(ids.slice(1).sort());
    expect(d2.find((d) => d.projectId === ids[0])!.status).toBe('unknown'); // без автоповтора — защита от дубля
    expect(s2.renders).toHaveLength(0);
  });

  it('«Получить готовое видео»: повторная отправка без рендера; двойное нажатие — одна отправка', async () => {
    const s = setup();
    const [id] = await approveFour(s);
    await s.worker.wake();
    await s.worker.drain();
    await s.delivery.drain();
    const before = s.renders.length;
    const sha = s.store.snapshot().projects[id!]!.video!.sha256.slice(0, 12);
    const slow = hangFirstUpload(s.tg);
    await s.app.handleUpdate(s.u.click(`vg|${id}|${sha}`, 1));
    await s.app.handleUpdate(s.u.click(`vg|${id}|${sha}`, 1));
    await tick();
    const active = Object.values(s.store.snapshot().deliveries!).filter((d) => d.projectId === id && d.requestedBy === 'owner');
    expect(active).toHaveLength(1);
    slow.release();
    await s.delivery.drain();
    expect(Object.values(s.store.snapshot().deliveries!).filter((d) => d.projectId === id && d.status === 'delivered')).toHaveLength(2);
    expect(s.renders.length).toBe(before);
    // ответ на нажатие приходит сразу, обработчик не ждёт загрузку
    expect(s.tg.calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => String(c.params.text))).toEqual(expect.arrayContaining(['Видео поставлено в очередь отправки', expect.stringMatching(/Не поставлено: 📤 Отправляется|в очереди/)]));
  });

  it('устаревшая версия не отправляется (сценарий изменён до отправки)', async () => {
    const s = setup();
    const [id] = await approveFour(s);
    const hang = hangFirstUpload(s.tg);
    await s.worker.wake();
    await s.worker.drain();
    await s.store.tx((st) => {
      const p = st.projects[st.deliveries![Object.keys(st.deliveries!).find((k) => st.deliveries![k]!.projectId !== id && st.deliveries![k]!.status === 'queued')!]!.projectId]!;
      p.supersededAt = new Date().toISOString();
      s.store.transition(p, 'rejected', 'сценарий изменён');
    });
    hang.release();
    await s.delivery.drain();
    const ds = Object.values(s.store.snapshot().deliveries!);
    expect(ds.filter((d) => d.status === 'cancelled')).toHaveLength(1);
    expect(ds.find((d) => d.status === 'cancelled')!.history.at(-1)!.note).toMatch(/устарела|rejected/);
  });

  it('видео p6 из пилота (до очереди, delivered=false) — «неизвестно» при старте и доступно кнопкой', async () => {
    const s = setup();
    const ep = loadEpisode('tasks-200');
    const file = path.join(s.store.videosDir, 'p6.mp4');
    writeFileSync(file, 'p6-video');
    const pid = await s.store.tx((st) => {
      const p = s.store.createProject(st, { title: 'Задач +200%, зарплата +0%', episode: ep, templateId: 'tasks-200', source: 'template' });
      s.store.transition(p, 'script_approved');
      s.store.transition(p, 'rendering');
      s.store.transition(p, 'rendered');
      p.video = { ...passedReview('a'.repeat(64)), file, sha256: 'a'.repeat(64), bytes: 11e6, version: 1, scriptHash: p.versions[0]!.hash, platform: 'youtube', renderMs: 97000, frames: 1072, durationSec: 35.7, delivered: false, deliveryAttempts: 2 };
      return p.id;
    });
    const rec = await s.store.tx((st) => recoverDeliveries(st, new Date().toISOString(), () => ++st.seq));
    expect(rec).toHaveLength(1);
    expect(rec[0]!.status).toBe('unknown');
    await s.app.handleUpdate(s.u.text(MENU.mine));
    await s.app.handleUpdate(s.u.click(`open|${pid}`, 1));
    const card = s.tg.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.params.text)).at(-1)!;
    expect(card).toMatch(/Доставка: ❔ Результат отправки неизвестен/);
    await s.app.handleUpdate(s.u.click(`vg|${pid}|${'a'.repeat(12)}`, 1));
    await s.delivery.drain();
    expect(s.tg.calls.filter((c) => c.method === 'sendVideo').at(-1)!.file).toBe(file);
    expect(s.store.snapshot().projects[pid]!.video!.delivered).toBe(true);
  });

  it('ошибка файла (4xx) → резервная отправка документом', async () => {
    const s = setup();
    const [id] = await approveFour(s);
    const orig = s.tg.upload.bind(s.tg);
    let n = 0;
    s.tg.upload = async (req) => {
      if (req.method === 'sendVideo' && n++ === 0) throw new TelegramUploadError('telegram.sendVideo: Bad Request: VIDEO_FILE_INVALID (HTTP 400)', 'definite', { method: req.method, bytes: 1, ms: 1, timeoutMs: 1, status: 400, description: 'Bad Request: VIDEO_FILE_INVALID' });
      return orig(req);
    };
    await s.worker.wake();
    await s.worker.drain();
    await s.delivery.drain();
    const d = Object.values(s.store.snapshot().deliveries!).find((x) => x.projectId === id)!;
    expect(d.status).toBe('delivered');
    expect(d.method).toBe('document');
  });
});

// ------------------------------------------------------------ настоящий HTTP-транспорт на локальном сервере

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

async function serve(handler: (req: IncomingMessage, body: Buffer) => { status: number; json?: unknown; hang?: boolean }): Promise<string> {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const r = handler(req, Buffer.concat(chunks));
      if (r.hang) return;
      res.writeHead(r.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r.json ?? {}));
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  const addr = server.address() as { port: number };
  return `http://127.0.0.1:${addr.port}`;
}

function upload(base: string, timeoutMs = 5000) {
  const dir = tmpDir();
  const file = path.join(dir, 'v.mp4');
  writeFileSync(file, Buffer.alloc(3 * 1024 * 1024, 7));
  const env = testEnv({ TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_UPLOAD_TIMEOUT_MS: String(timeoutMs) });
  return new HttpTelegramTransport(env, base).upload({ method: 'sendVideo', field: 'video', file, params: { chat_id: '1', caption: 'c' } });
}

describe('HTTP-транспорт загрузки: потоковая передача и классификация ошибок', () => {
  it('успех: корректный multipart потоком с Content-Length, файл передан побайтно', async () => {
    let parsed: FormData | undefined;
    let declared = 0;
    let received = 0;
    const base = await serve((req, body) => {
      declared = Number(req.headers['content-length']);
      received = body.length;
      void new Response(new Uint8Array(body), { headers: { 'content-type': String(req.headers['content-type']) } }).formData().then((f) => (parsed = f));
      return { status: 200, json: { ok: true, result: { message_id: 5, chat: { id: 1, type: 'private' }, date: 1, video: { file_id: 'F' } } } };
    });
    const m = await upload(base);
    await tick();
    await new Promise((r) => setTimeout(r, 20));
    expect(m.video?.file_id).toBe('F');
    expect(received).toBe(declared);
    expect(parsed!.get('chat_id')).toBe('1');
    expect(parsed!.get('caption')).toBe('c');
    const f = parsed!.get('video') as File;
    expect(f.name).toBe('v.mp4');
    expect(f.size).toBe(3 * 1024 * 1024);
    expect(Buffer.from(await f.arrayBuffer()).every((b) => b === 7)).toBe(true);
  });

  it('диагностика тайм-аута: файл передан целиком, сколько ждали ответа', async () => {
    const base = await serve(() => ({ status: 200, hang: true }));
    const e = (await upload(base, 400).catch((x: unknown) => x)) as TelegramUploadError;
    expect(e.kind).toBe('uncertain');
    expect(e.diag.sentBytes).toBeGreaterThan(3 * 1024 * 1024);
    expect(e.diag.waitedResponseMs).toBeGreaterThan(0);
  });

  it('4xx от Telegram — «точно не доставлено» со статусом и описанием', async () => {
    const base = await serve(() => ({ status: 400, json: { ok: false, error_code: 400, description: 'Bad Request: VIDEO_FILE_INVALID' } }));
    const e = (await upload(base).catch((x: unknown) => x)) as TelegramUploadError;
    expect(e).toBeInstanceOf(TelegramUploadError);
    expect(e.kind).toBe('definite');
    expect(e.diag).toMatchObject({ status: 400, description: 'Bad Request: VIDEO_FILE_INVALID', bytes: 3 * 1024 * 1024 });
  });

  it('5xx — «неизвестно»; 429 — «точно не доставлено» с retry_after', async () => {
    let base = await serve(() => ({ status: 502, json: { ok: false, description: 'Bad Gateway' } }));
    expect(((await upload(base).catch((x: unknown) => x)) as TelegramUploadError).kind).toBe('uncertain');
    await new Promise<void>((r) => server!.close(() => r()));
    base = await serve(() => ({ status: 429, json: { ok: false, description: 'Too Many Requests', parameters: { retry_after: 7 } } }));
    const e = (await upload(base).catch((x: unknown) => x)) as TelegramUploadError;
    expect(e.kind).toBe('definite');
    expect(e.diag.retryAfterSec).toBe(7);
  });

  it('тайм-аут (AbortError) — «неизвестно», с размером и временем в диагностике', async () => {
    const base = await serve(() => ({ status: 200, hang: true }));
    const e = (await upload(base, 300).catch((x: unknown) => x)) as TelegramUploadError;
    expect(e.kind).toBe('uncertain');
    expect(e.diag.errorName).toBe('AbortError');
    expect(e.message).toMatch(/тайм-аут/);
    expect(e.diag.ms).toBeGreaterThanOrEqual(250);
  });

  it('нет соединения (ECONNREFUSED) — «точно не доставлено»', async () => {
    const base = await serve(() => ({ status: 200 }));
    await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
    const e = (await upload(base).catch((x: unknown) => x)) as TelegramUploadError;
    expect(e.kind).toBe('definite');
    expect(e.diag.code).toBe('ECONNREFUSED');
  });
});
