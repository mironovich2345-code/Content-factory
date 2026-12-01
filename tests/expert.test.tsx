import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { estimateSpeechkitRequestRub, speechkitChars } from '../src/adapters/pricing.js';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { loadEpisode, loadExpertScript, READY_SCRIPTS } from '../src/bot/catalog.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { checkExpertScript, compileExpert, ExpertScript, wordCount } from '../src/expert/script.js';
import { FakeTtsTransport } from '../src/production/fakeTts.js';
import { alignBoundaries, planNarrationChunks } from '../src/production/narration.js';
import { MAX_TEMPO, produceVoiced } from '../src/production/produce.js';
import { checkSpeechLayout, retimeEpisode } from '../src/production/retime.js';
import { episodeLines, voiceEpisode, voicingForecast } from '../src/production/voicing.js';
import { BlockLayer } from '../src/video/engine/Blocks.js';
import { expertPlacement, isDarkScene } from '../src/video/engine/EpisodeVideo.js';
import { linePhrases, phraseLines, splitPhrases } from '../src/video/engine/phrases.js';
import { episodeDurationSec } from '../src/video/engine/schema.js';
import { accentTimes, checkEpisode, MAX_ACCENT_GAP } from '../src/video/engine/validate.js';
import { PALETTE_VALUES } from '../src/video/style/tokens.js';
import { FAKE, testEnv, tmpDir } from './helpers.js';

/** CF-03.3.2 — GENNADY 3.0: экспертный формат с анимированным ведущим. */
const script = loadExpertScript('ai-more-work');
const ep = loadEpisode('ai-more-work');
const palette = new Set(PALETTE_VALUES.map((c) => c.toUpperCase()));
const colorsIn = (svg: string) => new Set([...svg.matchAll(/(?:fill|stroke)="(#[0-9A-Fa-f]{6})"/g)].map((m) => m[1]!.toUpperCase()));
const speechEnv = () =>
  testEnv({ PAID_OPERATIONS_ALLOWED: 'true', YANDEX_SPEECHKIT_API_KEY: FAKE.yandex, YANDEX_FOLDER_ID: 'fake-folder' });

describe('GENNADY 3.0: экспертный сценарий и редакторская проверка', () => {
  it('эталон: 100–130 слов, ≥ 4 режимов, сюжет ≈ 20–30 %, проверка пройдена', () => {
    const r = checkExpertScript(script);
    expect(r.errors).toEqual([]);
    expect(r.words).toBeGreaterThanOrEqual(100);
    expect(r.words).toBeLessThanOrEqual(130);
    expect(Object.keys(r.modeShare).length).toBeGreaterThanOrEqual(5);
    expect(r.modeShare.story).toBeGreaterThanOrEqual(15);
    expect(r.modeShare.story).toBeLessThanOrEqual(35);
  });

  it('текст эталона — предложенный владельцем, с минимальными сокращениями под финал с призывом (CF-03.3.3)', () => {
    const text = script.segments.flatMap((s) => (s.lines ? s.lines.map((l) => l.text) : [s.text!])).join(' ');
    expect(text.startsWith('Ты освоил искусственный интеллект и теперь выполняешь часовую задачу за пять минут.')).toBe(true);
    expect(text).toContain('ИИ не гарантирует повышения зарплаты.');
    expect(text).toContain('Что произошло дальше? Повышение зарплаты? Нет.');
    expect(text.endsWith('Геннадий понял это после четвёртого отчёта.')).toBe(true);
    expect(wordCount(script)).toBe(111);
  });

  it('проверка ловит: исследование без источника, обещание повышения, непомеченные условные цифры, привязку к несуществующим словам', () => {
    const bad = (patch: (s: typeof script) => void) => {
      const s = structuredClone(script);
      patch(s);
      return checkExpertScript(ExpertScript.parse(s)).errors.join(' | ');
    };
    expect(bad((s) => (s.segments[5]!.text = 'По данным исследований, Геннадий показал скорость, но не ценность результата.'))).toMatch(/исследование или статистику без подтверждённого источника/);
    expect(bad((s) => (s.segments[9]!.lines![0]!.text = 'ИИ гарантирует повышение зарплаты.'))).toMatch(/обещание роста зарплаты/);
    expect(bad((s) => (s.segments[2]!.visual = { ...s.segments[2]!.visual, blocks: [] }))).toMatch(/условные цифры не помечены/);
    expect(bad((s) => ((s.segments[0]!.visual.blocks as { cue?: string }[])[1]!.cue = 'миллион долларов'))).toMatch(/нет слов «миллион долларов»/);
  });

  it('раскадровка: 11 сцен + финал с призывом, привязки к словам превращены во время, эпизод проходит проверку качества', () => {
    expect(ep.kind).toBe('expert');
    expect(ep.subtitles.style).toBe('expert');
    expect(ep.scenes).toHaveLength(12);
    expect(ep.scenes.at(-1)!.mode).toBe('cta');
    expect(JSON.stringify(ep)).not.toContain('"cue"');
    const r = checkEpisode(ep);
    expect(r.errors).toEqual([]);
    const d = episodeDurationSec(ep);
    expect(d).toBeGreaterThanOrEqual(45);
    expect(d).toBeLessThanOrEqual(60);
    // графика появляется на звучащих словах: «двадцать минут» — внутри реплики с этими словами
    const s3 = ep.scenes[2]!;
    const after = s3.blocks.find((b) => b.type === 'beforeAfter')!.items[1]!;
    const line = s3.lines.find((l) => l.text.includes('двадцать минут'))!;
    expect(after.t).toBeGreaterThan(line.t);
    expect(after.t).toBeLessThan(line.t + line.d);
  });

  it('динамика: акцент каждые ≤ 3 с, Геннадий исчезает из кадра, светлые и тёмные фоны чередуются', () => {
    const a = accentTimes(ep);
    for (let i = 1; i < a.length; i++) expect(a[i]! - a[i - 1]!, `после ${a[i - 1]} с`).toBeLessThanOrEqual(MAX_ACCENT_GAP.warn);
    expect(ep.scenes.filter((s) => !s.actors.length).length).toBeGreaterThanOrEqual(3);
    let switches = 0;
    for (let i = 1; i < ep.scenes.length; i++) if (isDarkScene(ep.scenes[i]!) !== isDarkScene(ep.scenes[i - 1]!)) switches++;
    expect(switches).toBeGreaterThanOrEqual(5);
    expect(new Set(ep.scenes.map((s) => s.mode))).toEqual(new Set(['typography', 'presenter', 'story', 'infographic', 'instruction', 'demonstration', 'cta']));
  });

  it('эталон доступен в Telegram первым в списке готовых сценариев', () => {
    expect(READY_SCRIPTS[0]!.id).toBe('ai-more-work');
  });
});

describe('GENNADY 3.0: субтитры', () => {
  it('фразы по смыслу, каждая — не больше 2 строк крупного шрифта', () => {
    for (const s of ep.scenes) for (const l of s.lines) for (const p of splitPhrases(l.text)) expect(phraseLines(p).length, p).toBeLessThanOrEqual(2);
    expect(splitPhrases('Первое. Замерь, сколько времени занимала работа до автоматизации.')).toEqual(['Первое. Замерь,', 'сколько времени занимала работа', 'до автоматизации.']);
  });

  it('фраза не закрывает лица и графику ни в одной сцене эталона', () => {
    for (const s of ep.scenes)
      for (const l of s.lines) {
        const ps = linePhrases(l);
        ps.forEach((p, i) => {
          const to = i + 1 < ps.length ? l.t + ps[i + 1]!.at : l.t + l.d;
          expect(expertPlacement(ep, s, p.text, l.t + p.at, to).covers, `${s.id}: ${p.text}`).toBe(false);
        });
      }
  });

  it('графические блоки рисуются только фирменной палитрой', () => {
    for (const s of ep.scenes)
      for (const k of [0.3, 0.6, 1]) {
        const svg = renderToStaticMarkup(
          <svg>
            <BlockLayer scene={s} t={s.duration * k} dark={isDarkScene(s)} />
          </svg>,
        );
        for (const c of colorsIn(svg)) expect(palette.has(c), `${s.id}: ${c}`).toBe(true);
      }
  });
});

describe('GENNADY 3.0: связная озвучка рассказчика', () => {
  it('реплики рассказчика (с озвученным призывом) объединяются в запросы ≤ 250 символов: 4 запроса вместо 20 — ≈ 1 ₽ вместо 5 ₽', () => {
    const env = speechEnv();
    const chunks = planNarrationChunks(ep);
    expect(chunks).toHaveLength(4);
    for (const c of chunks) expect(speechkitChars(c.text)).toBeLessThanOrEqual(250);
    expect(chunks.flatMap((c) => c.lines)).toHaveLength(episodeLines(ep).length);
    const perLine = episodeLines(ep).reduce((a, l) => a + estimateSpeechkitRequestRub(env, l.text), 0);
    const chunked = chunks.reduce((a, c) => a + estimateSpeechkitRequestRub(env, c.text), 0);
    expect(perLine).toBeCloseTo(5, 6);
    expect(chunked).toBeCloseTo(1, 6);
  });

  it('выравнивание: границы реплик найдены по паузам записи', async () => {
    const dir = tmpDir();
    mkdirSync(dir, { recursive: true });
    const texts = ['Вот Геннадий.', 'Раньше он тратил три часа на отчёты.', 'Теперь справляется за двадцать минут.'];
    const tts = new FakeTtsTransport();
    const mp3 = path.join(dir, 'c.mp3');
    await tts.synthesize({ text: texts.join(' '), outPath: mp3 } as never);
    const wav = path.join(dir, 'c.wav');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', mp3, '-ar', '48000', '-ac', '1', wav]);
    const segs = FakeTtsTransport.segments(texts.join(' '));
    const dur = segs.reduce((a, s) => a + s.speech + s.pause, 0);
    const b = await alignBoundaries(wav, texts, dur);
    expect(b.method).toBe('silence');
    // ожидаемые середины пауз после 1-го и 2-го предложения
    const mid1 = segs[0]!.speech + segs[0]!.pause / 2;
    const mid2 = segs[0]!.speech + segs[0]!.pause + segs[1]!.speech + segs[1]!.pause / 2;
    expect(b.cuts[0]).toBeCloseTo(mid1, 1);
    expect(b.cuts[1]).toBeCloseTo(mid2, 1);
    rmSync(dir, { recursive: true, force: true });
  });

  it('озвучка эталона: 4 запроса Василий/sales, журнал 1 ₽, фразы выровнены, повторный монтаж бесплатен', async () => {
    const env = speechEnv();
    const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
    const tts = new FakeTtsTransport();
    const sk = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), tts);
    expect(voicingForecast(env, ep, sk)).toMatchObject({ rub: 1, requests: 4, lines: 20, cachedLines: 0 });
    const deps = { env, speechkit: sk, dataDir: env.CF_DATA_DIR, hasRubberband: true, projectId: 'p1' };
    const v = await voiceEpisode(ep, deps);
    expect(tts.calls).toHaveLength(4);
    expect(tts.calls.every((c) => c.voice === 'vasily' && c.role === 'sales')).toBe(true);
    expect(v.lines).toHaveLength(20);
    expect(v.costRub).toBeCloseTo(1, 6);
    expect(ledger.spentRub({ videoId: 'p1' })).toBeCloseTo(1, 6);
    expect(v.lines.every((l) => l.align === 'silence' || l.align === 'single')).toBe(true);
    for (const l of v.lines) {
      // длительность реплики близка к «речи» тестового синтеза этого предложения (без пауз на краях)
      // оценка по темпу тестового синтеза (≈ 14 симв./с ± 10 %): разрезка не теряет и не прихватывает чужую речь
      const expected = [...l.text].length / 14;
      expect(Math.abs(l.durationSec - expected), l.text).toBeLessThan(expected * 0.18 + 0.2);
      expect(l.phrases![0]!.at).toBe(0);
      for (let i = 1; i < l.phrases!.length; i++) expect(l.phrases![i]!.at).toBeGreaterThan(l.phrases![i - 1]!.at);
    }
    const again = await voiceEpisode(ep, deps);
    expect(tts.calls).toHaveLength(4);
    expect(again.costRub).toBe(0);
    expect(again.cachedLines).toBe(20);
  }, 120_000);

  it('синхронизация: паузы рассказчика, графика внутри сцен, реплики без наложения', () => {
    const timings = episodeLines(ep).map((l) => ({ scene: l.scene, line: l.line, durationSec: ([...l.text].length / 14) * 0.95 }));
    const { episode, lines } = retimeEpisode(ep, timings);
    expect(checkSpeechLayout(episode, lines)).toEqual([]);
    const s4 = episode.scenes[3]!;
    const [, q, no] = s4.lines;
    expect(no!.t - (q!.t + q!.d - 0.1)).toBeGreaterThanOrEqual(0.5); // «Повышение зарплаты? … Нет.»
    expect(s4.blocks.find((b) => b.type === 'stamp')!.t).toBeCloseTo(no!.t, 1);
    for (const s of episode.scenes) for (const b of s.blocks) for (const it of b.items) expect(it.t).toBeLessThanOrEqual(s.duration + 1e-6);
  });
});

describe('GENNADY 3.0: полный бесплатный цикл', () => {
  it('MP4 1080×1920, 45–60 с, звук −14 LUFS ±1, ускорение ≤ ×1,18, себестоимость 1 ₽', async () => {
    const env = speechEnv();
    const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
    const sk = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), new FakeTtsTransport());
    const dir = tmpDir();
    mkdirSync(dir, { recursive: true });
    const r = await produceVoiced({
      env,
      episode: ep,
      projectId: 'px',
      out: path.join(dir, 'out.mp4'),
      workDir: path.join(dir, 'work'),
      dataDir: env.CF_DATA_DIR,
      speechkit: sk,
      budget: { remainingRub: () => 1, spend: async () => {} },
      renderVideo: async (episode, _env, file) => {
        const sec = episodeDurationSec(episode);
        execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=gray:s=108x192:r=30:d=${sec}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
      },
    });
    expect(r.durationSec).toBeGreaterThanOrEqual(45);
    expect(r.durationSec).toBeLessThanOrEqual(60);
    expect(r.tempo).toBeLessThanOrEqual(MAX_TEMPO);
    expect(Math.abs(r.audio.integratedLufs - -14)).toBeLessThanOrEqual(1);
    expect(r.audio.truePeakDb).toBeLessThanOrEqual(-1);
    expect(r.costRub).toBeCloseTo(1, 6);
    expect(r.sfx.length).toBeGreaterThanOrEqual(15);
    expect(checkEpisode(r.episode).errors).toEqual([]);
    expect(r.episode.scenes.flatMap((s) => s.lines).every((l) => l.phrases?.length)).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  }, 180_000);

  it('сценарий компилируется заново без расхождений (раскадровка детерминирована)', () => {
    expect(compileExpert(script)).toEqual(ep);
  });
});
