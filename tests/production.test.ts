import { mockQcConfig, mockPassedReview } from './visualQaFixture.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { loadEpisode } from '../src/bot/catalog.js';
import { DeliveryWorker } from '../src/bot/delivery.js';
import { BotApp } from '../src/bot/handlers.js';
import { MockTelegram, UpdateFactory } from '../src/bot/mockTransport.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger } from '../src/bot/telegram.js';
import { type RenderFn, RenderWorker } from '../src/bot/worker.js';
import { EditorialController } from '../src/editorial/controller.js';
import { fakeProblems, fakeStoryboard } from '../src/editorial/fixtures.js';
import { validateScript } from '../src/editorial/library.js';
import { mergeProblems } from '../src/editorial/research.js';
import { emptyEditorial } from '../src/editorial/types.js';
import { FakeTtsTransport } from '../src/production/fakeTts.js';
import { buildVoiceTrack, measure, mixAudio } from '../src/production/mix.js';
import { produceVoiced } from '../src/production/produce.js';
import { checkSpeechLayout, PAUSE, retimeEpisode, warp } from '../src/production/retime.js';
import { planSfx } from '../src/production/sfxPlan.js';
import { dspFilter, profileFor, VOICE_PROFILES } from '../src/production/voices.js';
import { episodeLines, voiceEpisode, voicingForecast } from '../src/production/voicing.js';
import { qcForecast } from '../src/qc/providers.js';
import { checkEpisode } from '../src/video/engine/validate.js';
import type { RenderOutcome } from '../src/video/renderRunner.js';
import { FAKE, testEnv, tmpDir } from './helpers.js';

const OWNER = 777000111;
const probe = (f: string) =>
  JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,r_frame_rate:format=duration', '-of', 'json', f]).toString()) as {
    streams: { codec_type: string; width?: number; height?: number; r_frame_rate?: string }[];
    format: { duration: string };
  };

function speechEnv(over: Record<string, string> = {}) {
  return testEnv({ QC_ENABLED: 'true', PAID_OPERATIONS_ALLOWED: 'true', YANDEX_SPEECHKIT_API_KEY: FAKE.yandex, YANDEX_FOLDER_ID: 'fake-folder', ...over });
}
function adapter(env = speechEnv()) {
  const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
  const tts = new FakeTtsTransport();
  return { env, ledger, tts, sk: new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), tts) };
}
/** Немое тестовое видео нужной длительности (вместо Remotion — быстро). */
function fakeVideo(file: string, sec: number, size = '216x384') {
  mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=white:s=${size}:r=30:d=${sec.toFixed(3)}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
}

describe('синхронизация сцен с озвучкой', () => {
  const ep = loadEpisode('tasks-200');
  const lines = episodeLines(ep);

  it('реплики идут друг за другом без наложения, с паузами реакции и комедийной паузой', () => {
    const durs = lines.map((l) => ({ scene: l.scene, line: l.line, durationSec: 2 + (l.text.length % 3) * 0.4 }));
    const { episode, lines: tl } = retimeEpisode(ep, durs);
    expect(checkSpeechLayout(episode, tl)).toEqual([]);
    expect(checkEpisode(episode).errors).toEqual([]);
    // смена говорящего в сцене 2: пауза ≥ base + speakerChange
    const s2 = tl.filter((t) => t.scene === 1);
    const gap = s2[1]!.sceneT - (s2[0]!.sceneT + s2[0]!.durationSec);
    expect(gap).toBeGreaterThanOrEqual(PAUSE.base + PAUSE.speakerChange - 1e-6);
    // субтитр = реплика: длительность = звук + удержание
    const l0 = episode.scenes[0]!.lines[0]!;
    expect(l0.d).toBeCloseTo(durs.find((d) => d.scene === 0 && d.line === 0)!.durationSec + PAUSE.hold, 3);
  });

  it('ключи камеры и персонажей переносятся монотонно и остаются в пределах сцены', () => {
    const durs = lines.map((l) => ({ scene: l.scene, line: l.line, durationSec: 3.1 }));
    const { episode } = retimeEpisode(ep, durs);
    for (const s of episode.scenes) {
      for (let i = 1; i < s.camera.length; i++) expect(s.camera[i]!.t).toBeGreaterThan(s.camera[i - 1]!.t);
      for (const a of s.actors) for (const k of a.track) expect(k.t).toBeLessThanOrEqual(s.duration + 1e-6);
    }
    expect(warp([[0, 0], [2, 4], [4, 5]], 1)).toBe(2);
    expect(warp([[0, 0], [2, 4], [4, 5]], 3)).toBe(4.5);
  });

  it('длинная озвучка: паузы сжимаются, реплики не обрезаются и не перекрываются', () => {
    const durs = lines.map((l) => ({ scene: l.scene, line: l.line, durationSec: 4.2 }));
    const full = retimeEpisode(ep, durs);
    const tight = retimeEpisode(ep, durs, { pauseScale: 0 });
    const total = (e: typeof full.episode) => e.scenes.reduce((a, s) => a + s.duration, 0);
    expect(total(tight.episode)).toBeLessThan(total(full.episode));
    expect(checkSpeechLayout(tight.episode, tight.lines)).toEqual([]);
  });
});

describe('голоса персонажей', () => {
  it('Геннадий — Василий без обработки; остальные — различимые постоянные профили', () => {
    expect(VOICE_PROFILES.gennady!.tts).toEqual({ voice: 'vasily', role: 'sales' });
    expect(dspFilter(profileFor('gennady'), true)).not.toMatch(/rubberband|asetrate/);
    const keys = ['boss', 'employee', 'sales', 'client', 'ai'].map((c) => JSON.stringify(profileFor(c).dsp));
    expect(new Set(keys).size).toBe(5);
    expect(dspFilter(profileFor('boss'), true)).toMatch(/rubberband=pitch=0\.84/);
    expect(dspFilter(profileFor('boss'), false)).toMatch(/asetrate/);
    expect(dspFilter(profileFor('ai'), true)).toMatch(/flanger/);
  });
});

describe('звуковые эффекты', () => {
  it('эффекты по действию: переход, удар, предметы, клавиатура, вздох; явные эффекты сцены', () => {
    const ep = structuredClone(loadEpisode('tasks-200'));
    ep.scenes[1]!.sfx = [{ id: 'door', t: 0.2, gainDb: 0 }];
    const cues = planSfx(ep);
    const ids = cues.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(['whoosh', 'impact', 'keyboard', 'door', 'sigh']));
    for (let i = 1; i < cues.length; i++) expect(cues[i]!.atSec).toBeGreaterThanOrEqual(cues[i - 1]!.atSec);
  });
});

describe('озвучка: кеш и журнал расходов', () => {
  it('каждая реплика — запрос с записью в журнал; повторный монтаж бесплатен; правка оплачивает только изменённую реплику', async () => {
    const { env, ledger, tts, sk } = adapter();
    const ep = loadEpisode('tasks-200');
    const deps = { env, speechkit: sk, dataDir: env.CF_DATA_DIR, hasRubberband: true, projectId: 'p1' };
    const first = await voiceEpisode(ep, deps);
    expect(first.lines).toHaveLength(9);
    expect(first.costRub).toBeCloseTo(9 * 0.25, 6);
    const paid = ledger.readAll().filter((e) => e.provider === 'yandex-speechkit' && e.status === 'ok');
    expect(paid).toHaveLength(9);
    expect(paid.every((e) => e.videoId === 'p1')).toBe(true);
    expect(ledger.spentRub({ videoId: 'p1' })).toBeCloseTo(2.25, 6);
    // повторный монтаж: всё из кеша
    const again = await voiceEpisode(ep, deps);
    expect(again.costRub).toBe(0);
    expect(again.cachedLines).toBe(9);
    expect(tts.calls).toHaveLength(9);
    // правка одной реплики
    const ed = structuredClone(ep);
    ed.scenes[0]!.lines[0]!.text = 'Задач стало втрое больше. Зарплата всё та же.';
    expect(voicingForecast(env, ed, sk)).toMatchObject({ lines: 9, cachedLines: 8, rub: 0.25 });
    const third = await voiceEpisode(ed, deps);
    expect(third.costRub).toBeCloseTo(0.25, 6);
    expect(tts.calls).toHaveLength(10);
  });

  it('потолок согласованной суммы: озвучка останавливается до запроса', async () => {
    const { env, sk, tts } = adapter();
    let spent = 0;
    await expect(
      voiceEpisode(loadEpisode('tasks-200'), {
        env,
        speechkit: sk,
        dataDir: env.CF_DATA_DIR,
        hasRubberband: true,
        projectId: 'p1',
        budget: { remainingRub: () => 1 - spent, spend: async (r) => void (spent += r) },
      }),
    ).rejects.toThrow(/остаток согласованной суммы/);
    expect(tts.calls).toHaveLength(4);
    expect(spent).toBeCloseTo(1, 6);
  });
});

describe('сведение звука', () => {
  it('речь + эффекты + музыка: −14 LUFS, без клиппинга; раздельная громкость', async () => {
    const { env, sk } = adapter();
    const dir = tmpDir();
    const ep = loadEpisode('tasks-200');
    const v = await voiceEpisode(ep, { env, speechkit: sk, dataDir: env.CF_DATA_DIR, hasRubberband: true, projectId: 'p' });
    const { episode, lines } = retimeEpisode(ep, v.lines.map((l) => ({ scene: l.scene, line: l.line, durationSec: l.durationSec })));
    const dur = episode.scenes.reduce((a, s) => a + s.duration, 0) + 4;
    const voice = await buildVoiceTrack(lines.map((t) => ({ file: v.lines.find((l) => l.scene === t.scene && l.line === t.line)!.file, atSec: t.startSec })), dur, dir);
    const levels = { voiceDb: 0, sfxDb: -8, musicDb: -22, music: true, targetLufs: -14, truePeakDb: -1.5 };
    const r = await mixAudio({ voiceTrack: voice, sfx: planSfx(episode), durationSec: dur, dataDir: env.CF_DATA_DIR, workDir: path.join(dir, 'm1'), levels });
    expect(Math.abs(r.integratedLufs + 14)).toBeLessThan(1);
    expect(r.truePeakDb).toBeLessThanOrEqual(-1);
    expect(r.maxVolumeDb).toBeLessThan(0);
    expect(Number(probe(r.file).format.duration)).toBeCloseTo(dur, 0);
    // без музыки и с тихими эффектами — громкость по-прежнему нормализована
    const quiet = await mixAudio({ voiceTrack: voice, sfx: [], durationSec: dur, dataDir: env.CF_DATA_DIR, workDir: path.join(dir, 'm2'), levels: { ...levels, music: false, sfxDb: -30 } });
    expect(Math.abs(quiet.integratedLufs + 14)).toBeLessThan(1);
    const m = await measure(quiet.file);
    expect(m.truePeakDb).toBeLessThanOrEqual(-1);
  }, 120_000);
});

describe('полный цикл (тестовая озвучка)', () => {
  it('MP4 1080×1920, 30 к/с, со звуком, 30–45 с, реплики без наложения', async () => {
    const { env, sk } = adapter();
    const dir = tmpDir();
    const out = path.join(dir, 'final.mp4');
    let envelopeLen = 0;
    const r = await produceVoiced({
      env,
      episode: loadEpisode('tasks-200'),
      projectId: 'p1',
      out,
      workDir: path.join(dir, 'w'),
      dataDir: env.CF_DATA_DIR,
      speechkit: sk,
      renderVideo: async (episode, envelope, file) => {
        envelopeLen = envelope.length;
        fakeVideo(file, episode.scenes.reduce((a, s) => a + s.duration, 0) + 4, '1080x1920');
      },
    });
    const p = probe(out);
    const v = p.streams.find((s) => s.codec_type === 'video')!;
    expect(p.streams.some((s) => s.codec_type === 'audio')).toBe(true);
    expect([v.width, v.height, v.r_frame_rate]).toEqual([1080, 1920, '30/1']);
    const d = Number(p.format.duration);
    expect(d).toBeGreaterThanOrEqual(30);
    expect(d).toBeLessThanOrEqual(45.1);
    expect(checkSpeechLayout(r.episode, r.timeline)).toEqual([]);
    expect(envelopeLen).toBeGreaterThan(30 * 30);
  }, 120_000);
});

// ------------------------------------------------------------ бот: пакет → согласование → 4 мультфильма со звуком

function botSetup() {
  const env = speechEnv({ ...mockQcConfig, OPENAI_API_KEY: FAKE.openai, TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: String(OWNER), TELEGRAM_SEND_ENABLED: 'true' });
  const tg = new MockTelegram();
  const store = new BotStore(env.CF_DATA_DIR);
  const messenger = new Messenger(env, tg);
  const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
  const tts = new FakeTtsTransport();
  const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), tts);
  let renders = 0;
  const render: RenderFn = async ({ episode, out, workDir }) => {
    renders++;
    // как настоящий рендер: рабочий каталог сегментов удаляется после склейки
    rmSync(workDir, { recursive: true, force: true });
    const sec = episode.scenes.reduce((a, s) => a + s.duration, 0) + (episode.cta.enabled ? episode.cta.duration : 0);
    fakeVideo(out, sec);
    return { file: out, ms: 10, frames: Math.round(sec * 30), segments: 1, reusedSegments: 0, peakGroupRss: 0, peakCgroupUsage: 0, peakCgroupWorkingSet: 0, leftoverProcesses: 0, bundleMs: 0, browserMs: 0 } satisfies RenderOutcome;
  };
  const deps: ConstructorParameters<typeof BotApp>[0] = { env, store, messenger, ledger, onJobQueued: () => void worker.wake() };
  const editorial = new EditorialController({ env, store, messenger, ledger, ownerChatId: OWNER, speechkit, onRenderQueued: () => void worker.wake() });
  deps.editorial = editorial;
  const app = new BotApp(deps);
  const delivery = new DeliveryWorker({ env, store, messenger, app, ownerChatId: OWNER, backoffMs: [0] });
  deps.delivery = delivery;
  const worker = new RenderWorker({ env, store, messenger, app, delivery, speechkit, render, ownerChatId: OWNER, progressIntervalMs: 0, onProjectRendered: (pid) => void editorial.onProjectRendered(pid) });
  mockPassedReview(worker);
  return { env, tg, store, ledger, editorial, app, worker, delivery, tts, u: new UpdateFactory(OWNER), renders: () => renders };
}
function button(tg: MockTelegram, label: string) {
  for (const c of [...tg.calls].reverse()) {
    const kb = (c.params.reply_markup as { inline_keyboard?: { text: string; callback_data?: string }[][] } | undefined)?.inline_keyboard;
    const b = kb?.flat().find((x) => x.text.includes(label));
    if (b?.callback_data) return { data: b.callback_data, msgId: c.messageId ?? 0 };
  }
  throw new Error(`нет кнопки ${label}`);
}
const texts = (tg: MockTelegram) => tg.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.params.text));

describe('бот: производство пакета со звуком', () => {
  it('утверждение пакета → прогноз → запуск: 4 мультфильма со звуком, без немого предпросмотра, себестоимость в журнале', async () => {
    const s = botSetup();
    await s.store.tx((st) => {
      const e = (st.editorial ??= emptyEditorial());
      mergeProblems(e, fakeProblems(4), { week: 'W', origin: 'research', now: 'n' }, 25);
      Object.values(e.problems).forEach((p, i) => {
        const id = `ls${++e.seq}`;
        const val = validateScript(s.env, fakeStoryboard(i), id, 1);
        e.scripts[id] = { id, problemId: p.id, week: 'W', angle: 'main', status: 'ready', versions: [{ ...val.version!, source: 'openai', createdAt: 'n' }], current: 1, forecastRub: 2, createdAt: `2026-12-01T00:0${i}:00Z` };
      });
    });
    await s.editorial.sendDigest({ force: true });
    const all = button(s.tg, 'Утвердить все');
    await s.app.handleUpdate(s.u.click(all.data, all.msgId));
    // немого предпросмотра нет — только предложение производства с прогнозом
    expect(Object.values(s.store.snapshot().jobs)).toHaveLength(0);
    // подтверждение расходов — коротко: сумма, лимит дня, кнопка; состав — в «Подробнее»
    const prop = texts(s.tg).at(-1)!;
    expect(prop).toMatch(/Озвучка 4 роликов: ≈ <b>\d+,\d+ ₽<\/b>.*Лимит дня 20 ₽/s);
    const det = s.store.snapshot().details![button(s.tg, 'Подробнее').data.split('|')[1]!]!.text;
    expect(det).toMatch(/Производство 4 мультфильмов со звуком.*Озвучка SpeechKit.*реплик, из кеша 0 — ≈ \d+,\d+ ₽/s);
    const go = button(s.tg, 'Запустить за');
    await s.app.handleUpdate(s.u.click(go.data, go.msgId));
    await s.app.handleUpdate(s.u.click(go.data, go.msgId));
    await s.worker.drain();
    await s.delivery.drain();
    const st = s.store.snapshot();
    const projects = Object.values(st.projects);
    expect(projects).toHaveLength(4);
    expect(Object.values(st.jobs).filter((j) => j.kind === 'render')).toHaveLength(4);
    expect(s.renders()).toBe(4);
    for (const p of projects) {
      expect(p.status).toBe('rendered');
      expect(p.video!.audio).toMatchObject({ lines: expect.any(Number), cachedLines: 0, fakeTts: true });
      expect(p.video!.audio!.costRub).toBeCloseTo(s.ledger.spentRub({ videoId: p.id }), 2);
      expect(probe(p.video!.file).streams.some((x) => x.codec_type === 'audio')).toBe(true);
      // Синтетический MP4 допускается фикстурой независимой приёмки.
      expect(p.video!.qc).toMatchObject({ costRub: 0, verdict: 'accept' });
      expect(p.video!.gate).toEqual({ sha256: p.video!.sha256, visual: 'passed', ai: 'passed' });
    }
    expect(s.tg.calls.filter((c) => c.method === 'sendVideo')).toHaveLength(4);
    expect(String(s.tg.calls.find((c) => c.method === 'sendVideo')!.params.caption)).toMatch(/Расходы: \d+,\d+ ₽ \(тестовая озвучка\)/);
    // один живой прогресс на весь пакет: этапы озвучки и звука, итог — в том же сообщении (без отдельного «итога пакета»)
    const editCalls = s.tg.calls.filter((c) => c.method === 'editMessageText' && /Производство|Готово/.test(String(c.params.text)));
    expect(new Set(editCalls.map((c) => c.params.message_id)).size).toBe(1);
    const edits = editCalls.map((c) => String(c.params.text));
    expect(edits.some((t) => /озвучка \d+\/\d+/.test(t))).toBe(true);
    expect(edits.some((t) => /звук и монтаж/.test(t))).toBe(true);
    expect(edits.at(-1)).toMatch(/Готово 4 из 4 за .* · \d+,\d+ ₽/);
    for (const t of edits) expect([...t.replace(/<[^>]+>/g, '')].length).toBeLessThanOrEqual(250);
    expect(texts(s.tg).some((t) => /Пакет .* готов/.test(t))).toBe(false);
    // промежуточные файлы звука не остаются на Volume
    const work = path.join(s.store.dir, 'work');
    expect(existsSync(work) ? readdirSync(work).filter((x) => x.endsWith('-audio')) : []).toEqual([]);
  }, 180_000);

  it.each([true, false])('ap4: сохраняет сценарий и кеш озвучки, исходный MP4 существует: %s', async (hasVideo) => {
    const s = botSetup();
    const pid = await s.store.tx((st) => {
      const p = s.store.createProject(st, { title: 'Запрос из четырёх частей', episode: loadEpisode('tasks-200'), source: 'owner' });
      s.store.transition(p, 'script_approved');
      p.approvedVersion = 1;
      p.approvedHash = p.versions[0]!.hash;
      const j = s.store.enqueue(st, { kind: 'render', projectId: p.id, version: 1, scriptHash: p.approvedHash, paid: true, approvedBudgetRub: 3 }).job;
      j.params = { voiced: 1 };
      return p.id;
    });
    const render = s.worker['d'].render;
    if (!hasVideo) s.worker['d'].render = async () => { throw new Error('после синхронизации с озвучкой: 01-s1-hook: блок main выходит за безопасную зону'); };
    await s.worker.wake();
    await s.delivery.drain();
    s.worker['d'].render = render;
    const before = s.store.snapshot().projects[pid]!;
    if (hasVideo) expect(before.video?.audio?.lines).toBeGreaterThan(0);
    else expect(before.status).toBe('needs_attention');
    await s.store.tx((st) => {
      const project = st.projects[pid]!;
      project.autopilot = { runId: 'ap4', released: true } as NonNullable<typeof project.autopilot>;
      if (project.video) delete project.video.gate;
    });
    const ttsCalls = s.tts.calls.length;
    const spent = s.ledger.spentRub();
    await s.app.handleUpdate(s.u.text('/rerender_ap4'));
    const confirm = button(s.tg, 'Подтвердить QC');
    expect(s.renders()).toBe(Number(hasVideo));
    await s.app.handleUpdate(s.u.click(confirm.data, confirm.msgId));
    await s.app.handleUpdate(s.u.click(confirm.data, confirm.msgId));
    await s.worker.drain();
    const after = s.store.snapshot().projects[pid]!;
    expect(s.renders()).toBe(Number(hasVideo) + 1);
    expect(after.versions).toEqual(before.versions);
    expect(after.video?.scriptHash).toBe(before.approvedHash);
    expect(after.video?.file).not.toBe(before.video?.file);
    expect(after.autopilot?.prevVideos?.[0]?.file).toBe(before.video?.file);
    if (hasVideo) expect(existsSync(before.video!.file)).toBe(true);
    expect(s.tts.calls).toHaveLength(ttsCalls);
    expect(s.ledger.spentRub()).toBe(spent);
  }, 120_000);

  it('невозможная компоновка останавливает озвучку и блокирует ручной повтор', async () => {
    const s = botSetup();
    const episode = loadEpisode('ai-more-work');
    episode.scenes[0]!.blocks[0]!.text = 'Ш'.repeat(95);
    const pid = await s.store.tx((st) => {
      const p = s.store.createProject(st, { title: 'Проверка композиции', episode, source: 'owner' });
      s.store.transition(p, 'script_approved');
      p.approvedVersion = 1;
      p.approvedHash = p.versions[0]!.hash;
      const job = s.store.enqueue(st, { kind: 'render', projectId: p.id, version: 1, scriptHash: p.approvedHash, paid: true, approvedBudgetRub: 5 }).job;
      job.params = { voiced: 1 };
      return p.id;
    });
    await s.worker.wake();
    const state = s.store.snapshot();
    const project = state.projects[pid]!;
    expect(s.tts.calls).toHaveLength(0);
    expect(s.renders()).toBe(0);
    expect(project.status).toBe('needs_attention');
    expect(Object.values(state.jobs)[0]?.diagnosis).toMatchObject({ kind: 'visual-layout', reason: expect.stringContaining('01-hook: h') });
    expect(s.app.projectButtons(project)).toEqual([]);
    await s.app.handleUpdate(s.u.click(`rr|${pid}|${project.token}`, 1));
    expect(Object.keys(s.store.snapshot().jobs)).toHaveLength(1);
    expect(texts(s.tg).join(' ')).not.toMatch(/сервис озвучки не ответил/);
  });

  it('повтор после сбоя: со звуком, остаток суммы, озвученные реплики из кеша бесплатно', async () => {
    const s = botSetup();
    const pid = await s.store.tx((st) => {
      const p = s.store.createProject(st, { title: 'Задач', episode: loadEpisode('tasks-200'), templateId: 'tasks-200', source: 'template' });
      s.store.transition(p, 'script_approved');
      p.approvedVersion = 1;
      p.approvedHash = p.versions[0]!.hash;
      const j = s.store.enqueue(st, { kind: 'render', projectId: p.id, version: 1, scriptHash: p.approvedHash, paid: true, approvedBudgetRub: 2.25 + qcForecast(s.env, 60).rub }).job;
      j.params = { voiced: 1 };
      return p.id;
    });
    // первый прогон: озвучка проходит, видео «падает»
    let fail = true;
    const orig = s.worker['d'].render;
    s.worker['d'].render = async (a) => {
      if (fail) throw new Error('chromium упал');
      return orig(a);
    };
    await s.worker.wake();
    await s.worker.drain();
    expect(s.store.snapshot().projects[pid]!.status).toBe('needs_attention');
    const spent1 = s.ledger.spentRub({ videoId: pid });
    expect(spent1).toBeCloseTo(2.25, 6);
    fail = false;
    const rr = button(s.tg, 'Повторить');
    await s.app.handleUpdate(s.u.click(rr.data, rr.msgId));
    await s.worker.drain();
    const p = s.store.snapshot().projects[pid]!;
    expect(p.status).toBe('rendered');
    expect(p.video!.audio!.cachedLines).toBe(9);
    expect(s.ledger.spentRub({ videoId: pid })).toBeCloseTo(spent1, 6);
    expect(s.tts.calls).toHaveLength(9);
  }, 120_000);
});
