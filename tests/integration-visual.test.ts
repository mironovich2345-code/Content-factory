import { mockQcConfig, mockPassedReview } from './visualQaFixture.js';
import { CHARACTERS } from '../src/video/characters/specs.js';
import { rmSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { loadEpisode, READY_SCRIPTS } from '../src/bot/catalog.js';
import { DeliveryWorker } from '../src/bot/delivery.js';
import { BotApp, MENU } from '../src/bot/handlers.js';
import { MockTelegram, UpdateFactory } from '../src/bot/mockTransport.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger } from '../src/bot/telegram.js';
import { type RenderFn, RenderWorker } from '../src/bot/worker.js';
import { EditorialController } from '../src/editorial/controller.js';
import { FakeTtsTransport } from '../src/production/fakeTts.js';
import { checkSpeechLayout, checkTimedVisuals, retimeEpisode, sceneEventTimes } from '../src/production/retime.js';
import { planSfx } from '../src/production/sfxPlan.js';
import { episodeLines } from '../src/production/voicing.js';
import { episodeDurationSec } from '../src/video/engine/schema.js';
import { markAnchor } from '../src/video/engine/faces.js';
import { checkEpisode } from '../src/video/engine/validate.js';
import type { RenderOutcome } from '../src/video/renderRunner.js';
import { FAKE, testEnv } from './helpers.js';

/**
 * CF-03.3.1: интеграция озвучки (CF-03.3) и Visual 2.0 на эталоне «Срочно. 23:47».
 */
const ep = loadEpisode('urgent-2347');
const timingsScaled = (k: number) => episodeLines(ep).map((l) => ({ scene: l.scene, line: l.line, durationSec: Math.round(((ep.scenes[l.scene]!.lines[l.line]!.d * k) / 1) * 1000) / 1000 }));

describe('CF-03.3.1: синхронизация эталона с озвучкой', () => {
  it('действие без слов (экраны, реакции) не сжимается до паузы между репликами', () => {
    const { episode } = retimeEpisode(ep, timingsScaled(0.8));
    ep.scenes.forEach((s, i) => {
      s.screens.forEach((sc, k) => {
        const n = episode.scenes[i]!.screens[k]!;
        expect(n.d, `${s.id} экран ${k}`).toBeCloseTo(sc.d, 2);
        const gaps = (x: typeof sc) => x.items.map((it) => it.t - x.t);
        gaps(n).forEach((g, j) => expect(g).toBeCloseTo(gaps(sc)[j]!, 2));
      });
    });
  });

  it('длинная и короткая озвучка: реплики без наложения, экраны/вибрация/свет внутри сцен, эпизод валиден', () => {
    for (const k of [0.6, 1, 1.25]) {
      for (const pauseScale of [1, 0.6, 0.3, 0]) {
        const { episode, lines } = retimeEpisode(ep, timingsScaled(k), { pauseScale });
        expect(checkSpeechLayout(episode, lines), `k=${k} p=${pauseScale}`).toEqual([]);
        expect(checkTimedVisuals(ep, episode), `k=${k} p=${pauseScale}`).toEqual([]);
        const dur = episodeDurationSec(episode);
        if (dur <= 45) expect(checkEpisode(episode).errors, `k=${k} p=${pauseScale}`).toEqual([]);
        // ключи персонажей не выходят за сцену и идут по возрастанию
        for (const s of episode.scenes) for (const a of s.actors) for (let i = 1; i < a.track.length; i++) expect(a.track[i]!.t).toBeGreaterThanOrEqual(a.track[i - 1]!.t - 1e-6);
        for (const s of episode.scenes) expect(Math.max(0, ...sceneEventTimes(s))).toBeLessThanOrEqual(s.duration + 1e-6);
      }
    }
  });

  it('комедийная пауза перед панчлайном на сверхкрупном плане ≥ 0,6 с', () => {
    const { episode } = retimeEpisode(ep, timingsScaled(1));
    const s = episode.scenes.find((x) => x.id === 's6-to-camera')!;
    const [a, b] = s.lines;
    expect(b!.t - (a!.t + a!.d - 0.15)).toBeGreaterThanOrEqual(0.6);
  });

  it('звуки: уведомления, вибрация телефона и будильник — по экранам и вибрации предметов', () => {
    const { episode } = retimeEpisode(ep, timingsScaled(1));
    const cues = planSfx(episode);
    const ids = (id: string) => cues.filter((c) => c.id === id);
    expect(ids('notification').length).toBeGreaterThanOrEqual(6);
    expect(ids('phone_vibrate').length).toBeGreaterThanOrEqual(4);
    expect(ids('alarm')).toHaveLength(1);
    // будильник — в последней сцене, первый сигнал вибрации — в первые полсекунды
    const starts = episode.scenes.reduce<number[]>((acc, s) => [...acc, (acc.at(-1) ?? 0) + s.duration], [0]);
    expect(ids('alarm')[0]!.atSec).toBeGreaterThan(starts.at(-2)!);
    expect(ids('phone_vibrate')[0]!.atSec).toBeLessThan(0.5);
  });

  it('значок над головой лежащего героя — над головой, а не на часах у кровати', () => {
    const s = ep.scenes[0]!;
    const g = s.actors[0]!.track[0]!;
    const m = markAnchor(CHARACTERS.gennady!, g.scale!, g.rotate!);
    const mark = { x: g.x! + m.x, y: g.y! + m.y };
    const clock = s.props.find((p) => p.type === 'digitalClock')!;
    const cw = 120 * clock.scale + 80 * g.scale!;
    // значок не попадает в прямоугольник часов (с запасом на размер значка)
    const inside = Math.abs(mark.x - clock.x) < cw && mark.y > clock.y - 110 * clock.scale - 70 * g.scale! && mark.y < clock.y + 70 * g.scale!;
    expect(inside).toBe(false);
    expect(mark.y).toBeLessThan(clock.y - 110 * clock.scale);
  });
});

describe('CF-03.3.1: запуск эталона из Telegram (бесплатно, тестовая озвучка)', () => {
  it('«Создать мультфильм» → «Срочно. 23:47» → «Утвердить» → прогноз → «Запустить» → видео со звуком', async () => {
    expect(READY_SCRIPTS.some((r) => r.id === 'urgent-2347')).toBe(true);
    const OWNER = 7001;
    const env = testEnv({
      ...mockQcConfig,
      OPENAI_API_KEY: FAKE.openai,
      TELEGRAM_BOT_TOKEN: FAKE.telegram,
      TELEGRAM_OWNER_ID: String(OWNER),
      TELEGRAM_SEND_ENABLED: 'true',
      PAID_OPERATIONS_ALLOWED: 'true',
      YANDEX_SPEECHKIT_API_KEY: FAKE.yandex,
      YANDEX_FOLDER_ID: 'fake-folder',
    });
    const tg = new MockTelegram();
    const store = new BotStore(env.CF_DATA_DIR);
    const messenger = new Messenger(env, tg);
    const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
    const tts = new FakeTtsTransport();
    const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), tts);
    const rendered: number[] = [];
    const render: RenderFn = async ({ episode, out, workDir }) => {
      rmSync(workDir, { recursive: true, force: true });
      const sec = episodeDurationSec(episode);
      rendered.push(sec);
      const { execFileSync } = await import('node:child_process');
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=gray:s=108x192:r=30:d=${sec}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]);
      return { file: out, ms: 10, frames: Math.round(sec * 30), segments: 1, reusedSegments: 0, peakGroupRss: 0, peakCgroupUsage: 0, peakCgroupWorkingSet: 0, leftoverProcesses: 0, bundleMs: 0, browserMs: 0 } satisfies RenderOutcome;
    };
    const deps: ConstructorParameters<typeof BotApp>[0] = { env, store, messenger, ledger, onJobQueued: () => void worker.wake() };
    const editorial = new EditorialController({ env, store, messenger, ledger, ownerChatId: OWNER, speechkit, onRenderQueued: () => void worker.wake() });
    deps.editorial = editorial;
    const app = new BotApp(deps);
    const delivery = new DeliveryWorker({ env, store, messenger, app, ownerChatId: OWNER, backoffMs: [0] });
    deps.delivery = delivery;
    const worker = new RenderWorker({ env, store, messenger, app, delivery, speechkit, render, ownerChatId: OWNER, progressIntervalMs: 0 });
    mockPassedReview(worker);
    const u = new UpdateFactory(OWNER);
    const button = (label: string) => {
      for (const c of [...tg.calls].reverse()) {
        const kb = (c.params.reply_markup as { inline_keyboard?: { text: string; callback_data?: string }[][] } | undefined)?.inline_keyboard;
        const b = kb?.flat().find((x) => x.text.includes(label));
        if (b?.callback_data) return { data: b.callback_data, msgId: c.messageId ?? 0 };
      }
      throw new Error(`нет кнопки ${label}`);
    };

    await app.handleUpdate(u.text(MENU.create));
    const create = button('Срочно. 23:47');
    await app.handleUpdate(u.click(create.data, create.msgId));
    const approve = button('Утвердить');
    await app.handleUpdate(u.click(approve.data, approve.msgId));
    // без оплаты ничего не запускается: сначала прогноз
    expect(Object.values(store.snapshot().jobs)).toHaveLength(0);
    const texts = tg.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.params.text));
    expect(texts.at(-1)).toMatch(/Озвучка «Срочно\. 23:47»: ≈ <b>2,01 ₽<\/b>/);
    const go = button('Запустить за');
    await app.handleUpdate(u.click(go.data, go.msgId));
    await app.handleUpdate(u.click(go.data, go.msgId)); // двойное нажатие — одна задача
    await worker.drain();
    await delivery.drain();
    const st = store.snapshot();
    expect(Object.values(st.jobs).filter((j) => j.kind === 'render')).toHaveLength(1);
    const p = Object.values(st.projects)[0]!;
    expect(p.status).toBe('rendered');
    expect(p.video!.audio).toMatchObject({ lines: 8, cachedLines: 0, fakeTts: true });
    expect(p.video!.audio!.sfx).toBeGreaterThanOrEqual(15);
    expect(p.video!.audio!.costRub).toBeCloseTo(2, 6);
    expect(ledger.spentRub({ videoId: p.id })).toBeCloseTo(2, 6);
    expect(tts.calls).toHaveLength(8);
    expect(tts.calls.every((c) => c.voice === 'vasily' && c.role === 'sales')).toBe(true);
    expect(rendered[0]).toBeGreaterThanOrEqual(30);
    expect(rendered[0]).toBeLessThanOrEqual(45);
    expect(tg.calls.filter((c) => c.method === 'sendVideo')).toHaveLength(1);
  }, 180_000);
});
