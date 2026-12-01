import type React from 'react';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PROJECT_ROOT } from '../src/config/env.js';
import { Character, STILL } from '../src/video/characters/Character.js';
import { CHARACTER_IDS, CHARACTERS } from '../src/video/characters/specs.js';
import { buildUtmUrl, CTA_LEGAL, CTA_STANDARD, parseChatplacePlatforms, PLATFORMS, resolveCta } from '../src/video/engine/cta.js';
import { layoutCaption } from '../src/video/engine/layout.js';
import { computeEnvelope } from '../src/video/engine/envelope.js';
import { blinkAt, sampleCamera, sampleDiscrete, sampleNumber, talkAt } from '../src/video/engine/sample.js';
import { episodeDurationSec, parseEpisode } from '../src/video/engine/schema.js';
import { checkEpisode, FORBIDDEN_IN_VIDEO } from '../src/video/engine/validate.js';
import { LOCATIONS, Location } from '../src/video/locations/Locations.js';
import { Prop, PROP_TYPES } from '../src/video/props/Props.js';
import { EMOTION_PARAMS, EMOTIONS } from '../src/video/rig/emotions.js';
import { POSE_HANDS, POSE_PARAMS, POSES } from '../src/video/rig/poses.js';
import { WEBPACK_CACHE_DIR } from '../src/video/render.js';
import { PALETTE, PALETTE_VALUES } from '../src/video/style/tokens.js';
import { tmpDir } from './helpers.js';

const demoRaw = JSON.parse(readFileSync(path.join(PROJECT_ROOT, 'src/video/episodes/ai-replacement.json'), 'utf8'));
const demo = parseEpisode(demoRaw);
const colorsIn = (svg: string) => new Set([...svg.matchAll(/(?:fill|stroke)="(#[0-9A-Fa-f]{6})"/g)].map((m) => m[1]!.toUpperCase()));
const palette = new Set(PALETTE_VALUES.map((c) => c.toUpperCase()));
const render = (el: React.ReactElement) => renderToStaticMarkup(<svg>{el}</svg>);

describe('визуальный стандарт gennady-editorial-v1', () => {
  it('в исходниках видео нет цветов вне палитры (hex только в tokens.ts)', () => {
    const dirs = ['characters', 'props', 'locations', 'engine', 'gallery', 'rig'].map((d) => path.join(PROJECT_ROOT, 'src/video', d));
    for (const dir of dirs) {
      for (const f of readdirSync(dir).filter((x) => /\.tsx?$/.test(x))) {
        const src = readFileSync(path.join(dir, f), 'utf8');
        expect(src.match(/#[0-9A-Fa-f]{6}\b/g), `${f} содержит hex-цвет`).toBeNull();
      }
    }
  });

  it('все персонажи во всех эмоциях и позах рисуются только палитрой', () => {
    for (const id of CHARACTER_IDS) {
      for (const e of EMOTIONS) {
        const svg = render(<Character spec={CHARACTERS[id]!} face={EMOTION_PARAMS[e]} pose={POSE_PARAMS.stand} hands={POSE_HANDS.stand} motion={STILL} uid="t" />);
        for (const c of colorsIn(svg)) expect(palette.has(c), `${id}/${e}: ${c}`).toBe(true);
      }
      for (const p of POSES) {
        const svg = render(<Character spec={CHARACTERS[id]!} face={EMOTION_PARAMS.neutral} pose={POSE_PARAMS[p]} hands={POSE_HANDS[p]} motion={STILL} uid="t" />);
        for (const c of colorsIn(svg)) expect(palette.has(c), `${id}/${p}: ${c}`).toBe(true);
      }
    }
  });

  it('реквизит и локации — только палитра', () => {
    for (const t of PROP_TYPES) for (const c of colorsIn(render(<Prop type={t} alert progress={1} />))) expect(palette.has(c), `${t}: ${c}`).toBe(true);
    for (const l of LOCATIONS) for (const c of colorsIn(render(<Location id={l} />))) expect(palette.has(c), `${l}: ${c}`).toBe(true);
  });

  it('Геннадий: серый кот, чёрный костюм, белая рубашка, красный галстук — и ни у кого больше полного набора', () => {
    const g = CHARACTERS.gennady!;
    expect(g).toMatchObject({ species: 'cat', jacket: PALETTE.suit, shirt: PALETTE.creamLight, tie: PALETTE.red });
    expect([PALETTE.grey500, PALETTE.grey700]).toContain(g.fur);
    for (const id of CHARACTER_IDS.filter((x) => x !== 'gennady')) {
      const s = CHARACTERS[id]!;
      expect(s.jacket === PALETTE.suit && s.tie === PALETTE.red && s.species === 'cat', id).toBe(false);
    }
  });

  it('пять второстепенных персонажей с разными видами и силуэтами', () => {
    const others = CHARACTER_IDS.filter((x) => x !== 'gennady').map((id) => CHARACTERS[id]!);
    expect(others).toHaveLength(5);
    expect(new Set(others.map((o) => o.species)).size).toBe(5);
    expect(new Set(others.map((o) => `${o.build.shoulder}-${o.build.leg}`)).size).toBe(5);
  });

  it('модульность: эмоция меняет брови/рот, моргание — веки, речь — открытый рот', () => {
    const g = CHARACTERS.gennady!;
    const base = render(<Character spec={g} face={EMOTION_PARAMS.neutral} pose={POSE_PARAMS.stand} hands={POSE_HANDS.stand} motion={STILL} uid="a" />);
    const angry = render(<Character spec={g} face={EMOTION_PARAMS.outraged} pose={POSE_PARAMS.stand} hands={POSE_HANDS.stand} motion={STILL} uid="a" />);
    const blink = render(<Character spec={g} face={EMOTION_PARAMS.neutral} pose={POSE_PARAMS.stand} hands={POSE_HANDS.stand} motion={{ ...STILL, blink: 1 }} uid="a" />);
    const talk = render(<Character spec={g} face={EMOTION_PARAMS.neutral} pose={POSE_PARAMS.stand} hands={POSE_HANDS.stand} motion={{ ...STILL, talk: 1 }} uid="a" />);
    expect(angry).not.toBe(base);
    expect(angry).toMatch(/rotate\(32 /);
    expect(blink).not.toBe(base);
    expect((talk.match(/fill="#E07A73"/g) ?? []).length).toBeGreaterThan(0); // язык виден при открытом рте
    expect(base).not.toMatch(/fill="#E07A73"/);
  });

  it('15 эмоций и 9 поз (GENNADY VISUAL 2.0)', () => {
    expect(EMOTIONS).toHaveLength(15);
    expect(POSES).toHaveLength(9);
  });
});

describe('движок: выборка состояния', () => {
  const track = [
    { t: 0, x: 0, emotion: 'neutral' as const },
    { t: 2, x: 100, emotion: 'outraged' as const },
  ];
  it('числовые поля плавно интерполируются', () => {
    expect(sampleNumber(track, 'x', 0, 0)).toBe(0);
    expect(sampleNumber(track, 'x', 1, 0)).toBeCloseTo(50);
    expect(sampleNumber(track, 'x', 5, 0)).toBe(100);
  });
  it('эмоции смешиваются за 0,35 с после ключа', () => {
    const s = sampleDiscrete(track, 'emotion', 2.1, 'neutral');
    expect(s.cur).toBe('outraged');
    expect(s.k).toBeGreaterThan(0);
    expect(s.k).toBeLessThan(1);
    expect(sampleDiscrete(track, 'emotion', 3, 'neutral').k).toBe(1);
  });
  it('моргание периодическое и у разных персонажей в разное время', () => {
    const frames = Array.from({ length: 300 }, (_, i) => blinkAt('gennady', i / 30));
    expect(frames.filter((v) => v > 0.5).length).toBeGreaterThan(2);
    const other = Array.from({ length: 300 }, (_, i) => blinkAt('boss', i / 30));
    expect(frames).not.toEqual(other);
  });
  it('рот: процедурно без аудио, по огибающей при наличии аудио', () => {
    const lines = [{ actor: 'g', text: 'Привет, мир', t: 1, d: 2 }];
    expect(talkAt(lines, 'g', 0.5).source).toBe('silent');
    expect(talkAt(lines, 'g', 1.5).source).toBe('procedural');
    const env = { values: Array.from({ length: 90 }, (_, i) => (i > 45 ? 1 : 0)), fps: 30, offsetSec: 0 };
    expect(talkAt(lines, 'g', 1.2, env)).toMatchObject({ source: 'audio-envelope', open: 0 });
    expect(talkAt(lines, 'g', 2.0, env).open).toBeGreaterThan(0.9);
  });
  it('камера: плавный зум, жёсткая смена плана и наклон', () => {
    const s = demo.scenes[0]!;
    const mid = sampleCamera(s, 3.35);
    expect(mid.zoom).toBeGreaterThan(1.8);
    expect(mid.zoom).toBeLessThan(2.0);
    expect(sampleCamera(s, 1.38).zoom).toBeLessThan(1.45);
    expect(sampleCamera(s, 1.41).zoom).toBeGreaterThan(1.95);
    expect(sampleCamera(s, 1.5).rotate).toBe(6);
  });
});

describe('JSON-сценарии', () => {
  it('демонстрационный мультфильм проходит схему и проверки; 30–45 с', () => {
    const r = checkEpisode(demoRaw);
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    const d = episodeDurationSec(demo);
    expect(d).toBeGreaterThanOrEqual(30);
    expect(d).toBeLessThanOrEqual(45);
  });
  it('ошибки сценария обнаруживаются до рендера', () => {
    const clone = () => JSON.parse(JSON.stringify(demoRaw));
    let x = clone();
    x.scenes[0].actors[0].ref = 'stranger';
    expect(checkEpisode(x).ok).toBe(false);
    x = clone();
    x.scenes[0].lines[0].d = 99;
    expect(checkEpisode(x).ok).toBe(false);
    x = clone();
    x.scenes[0].lines[0].text = 'очень '.repeat(20).trim();
    expect(checkEpisode(x).errors.join()).toMatch(/строк/);
    x = clone();
    x.scenes[0].captions[0].y = 100;
    expect(checkEpisode(x).errors.join()).toMatch(/безопасной зоны/);
    x = clone();
    x.scenes = x.scenes.slice(0, 2);
    expect(checkEpisode(x).errors.join()).toMatch(/длительность/);
    x = clone();
    x.scenes[0].actors[0].track[0].emotion = 'happy-dance';
    expect(checkEpisode(x).ok).toBe(false);
  });
});

describe('стандарт CTA и ChatPlace', () => {
  const STD = 'Напиши «КАК» в комментариях, и я отправлю тебе материал';
  it('утверждённый текст CTA — дословно', () => {
    expect(CTA_STANDARD('КАК')).toBe(STD);
  });
  it('ChatPlace подтверждён и площадка допускает CTA → стандартная фраза и кодовое слово', () => {
    for (const p of ['youtube', 'telegram'] as const) {
      const c = resolveCta(demo, p, { chatplaceConfirmed: [p] });
      expect(c).toMatchObject({ show: true, mechanism: 'chatplace', text: STD, keyword: 'КАК', containsAdvertising: true });
      const u = new URL(c.attributionUrl!);
      expect(u.searchParams.get('utm_source')).toBe(p);
      expect(u.searchParams.get('utm_content')).toBe('ai-replacement_v3');
    }
  });
  it('ChatPlace не подтверждён → нейтральная концовка, отправку материала не обещаем', () => {
    const c = resolveCta(demo, 'youtube');
    expect(c).toMatchObject({ show: true, mechanism: 'none', containsAdvertising: false });
    expect(c.keyword).toBeUndefined();
    expect(c.text).not.toMatch(/«КАК»|отправлю|материал/);
    expect(c.reason).toMatch(/не подтверждена/);
  });
  it('Instagram: CTA-воронка выключена юридическим правилом даже при подтверждённом ChatPlace', () => {
    const c = resolveCta(demo, 'instagram', { chatplaceConfirmed: ['instagram'] });
    expect(c).toMatchObject({ mechanism: 'none', containsAdvertising: false });
    expect(c.reason).toMatch(/запрещена/);
    expect(CTA_LEGAL.instagram.allowed).toBe(false);
  });
  it('CTA отключается в сценарии и отдельно для площадки', () => {
    expect(resolveCta({ ...demo, cta: { ...demo.cta, enabled: false } }, 'telegram', { chatplaceConfirmed: ['telegram'] }).show).toBe(false);
    expect(resolveCta({ ...demo, cta: { ...demo.cta, overrides: { telegram: { enabled: false } } } }, 'telegram', { chatplaceConfirmed: ['telegram'] }).show).toBe(false);
  });
  it('в ролике не показываются продукт, цена, покупка и платное обучение', () => {
    for (const p of PLATFORMS) for (const m of [[], [...PLATFORMS]]) {
      const c = resolveCta(demo, p, { chatplaceConfirmed: m as (typeof PLATFORMS)[number][] });
      for (const [re] of FORBIDDEN_IN_VIDEO) expect(c.text, `${p}: ${c.text}`).not.toMatch(re);
    }
  });
  it('список площадок ChatPlace берётся из переменной и фильтруется', () => {
    expect(parseChatplacePlatforms(' Telegram , vk ,youtube')).toEqual(['telegram', 'youtube']);
    expect(parseChatplacePlatforms(undefined)).toEqual([]);
  });
  it('UTM строится корректно; кодовое слово — только «КАК»', () => {
    expect(buildUtmUrl('https://mironovich.pro/?a=1', { source: 's', campaign: 'c', content: 'x' })).toContain('a=1&utm_source=s');
    const x = JSON.parse(JSON.stringify(demoRaw));
    x.cta.keyword = 'ХОЧУ';
    expect(checkEpisode(x).ok).toBe(false);
  });
  it('собственной рассылки в Direct нет: в движке нет отправки сообщений', () => {
    const src = readdirSync(path.join(PROJECT_ROOT, 'src/video/engine')).map((f) => readFileSync(path.join(PROJECT_ROOT, 'src/video/engine', f), 'utf8')).join('\n');
    expect(src).not.toMatch(/sendMessage|graph\.facebook\.com|api\.telegram\.org/);
  });
});

describe('контент-стратегия: правила сценария', () => {
  const clone = () => JSON.parse(JSON.stringify(demoRaw));
  it('демо — для сотрудников, с триггерами; Геннадий в кадре с первого кадра', () => {
    expect(demo.strategy.audience).toBe('employees');
    expect(demo.strategy.triggers.length).toBeGreaterThanOrEqual(3);
    const g = demo.scenes[0]!.actors.find((a) => a.ref === 'gennady')!;
    expect(g.track[0]!.t).toBe(0);
  });
  it('Геннадий позже 3 секунд → ошибка', () => {
    const x = clone();
    const g = x.scenes[0].actors.find((a: { ref: string }) => a.ref === 'gennady');
    g.track[0].x = -400;
    g.track.push({ t: 3.9, x: -400 }, { t: 4.3, x: 540 });
    expect(checkEpisode(x).errors.join()).toMatch(/первые 3 с/);
  });
  it('в репликах, надписях и CTA нельзя упоминать продукт, цену, покупку и платное обучение', () => {
    const cases = ['Курс всего за 1 993 ₽', 'Заходи в AI Career', 'Купи сейчас со скидкой', 'Платное обучение для офиса', 'Всего 990 руб.'];
    for (const text of cases) {
      const x = clone();
      x.scenes[0].lines[0].text = text;
      expect(checkEpisode(x).errors.join(), text).toMatch(/нельзя упоминать/);
    }
    const y = clone();
    y.cta.overrides = { youtube: { text: 'Покупай курс по ссылке' } };
    expect(checkEpisode(y).errors.join()).toMatch(/нельзя упоминать/);
    expect(checkEpisode(clone()).ok).toBe(true);
  });
  it('надпись, которая не помещается даже после уменьшения шрифта, — ошибка', () => {
    const x = clone();
    x.scenes[0].captions[0] = { text: 'ОЧЕНЬДЛИННОЕСЛОВОБЕЗПРОБЕЛОВКОТОРОЕНЕВЛЕЗЕТ', t: 2.3, d: 2, style: 'stamp', x: 900, y: 600 };
    expect(checkEpisode(x).errors.join()).toMatch(/обрезается по краю/);
  });
});

describe('раскладка крупных надписей', () => {
  it('у края кадра шрифт уменьшается, пока надпись не поместится', () => {
    const center = layoutCaption('ОПТИМИЗИРОВАН', 'stamp', 540);
    const edge = layoutCaption('ОПТИМИЗИРОВАН', 'stamp', 700);
    expect(center.fits && edge.fits).toBe(true);
    expect(edge.fs).toBeLessThan(center.fs);
    expect(edge.left).toBeGreaterThanOrEqual(40);
    expect(edge.right).toBeLessThanOrEqual(1040);
  });
  it('все надписи и счётчики демо помещаются в кадр', () => {
    for (const s of demo.scenes) for (const c of s.captions) expect(layoutCaption(c.text, c.style, c.x).fits, c.text).toBe(true);
  });
  it('неразрывный пробел не даёт оставить «ИИ» одной строкой', () => {
    expect(layoutCaption('«ВСЕХ ЗАМЕНИМ НА\u00a0ИИ»', 'title', 540).lines).toEqual(['«ВСЕХ ЗАМЕНИМ', 'НА\u00a0ИИ»']);
  });
});

describe('рендер-окружение', () => {
  it('кеш webpack: node_modules/.cache → отдельный каталог; права на node_modules не выдаются', () => {
    const df = readFileSync(path.join(PROJECT_ROOT, 'Dockerfile'), 'utf8');
    expect(df).toContain(`ln -s ${WEBPACK_CACHE_DIR} /app/node_modules/.cache`);
    const env = readFileSync(path.join(PROJECT_ROOT, 'docker/runtime-env.sh'), 'utf8');
    expect(env).toContain(`mkdir -p ${WEBPACK_CACHE_DIR} && chown app:app ${WEBPACK_CACHE_DIR}`);
    for (const f of [df, env, readFileSync(path.join(PROJECT_ROOT, 'docker/entrypoint.sh'), 'utf8')]) {
      expect(f).not.toMatch(/chown[^\n]*node_modules/);
      expect(f).not.toMatch(/chmod[^\n]*node_modules/);
    }
  });

  it('огибающая аудио: тишина → 0, тон → 1 (FFmpeg, без сети)', async () => {
    const f = path.join(tmpDir(), 'a.wav');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-f', 'lavfi', '-i', 'sine=f=300:d=1:r=8000', '-filter_complex', '[0]atrim=0:1[s];[s][1]concat=n=2:v=0:a=1', f]);
    const env = await computeEnvelope(f, 30);
    expect(env.length).toBeGreaterThanOrEqual(59);
    expect(Math.max(...env.slice(0, 25))).toBeLessThan(0.05);
    expect(Math.min(...env.slice(35, 55))).toBeGreaterThan(0.8);
  });
});
