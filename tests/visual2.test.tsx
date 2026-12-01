import type React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PROJECT_ROOT } from '../src/config/env.js';
import { Character, STILL } from '../src/video/characters/Character.js';
import { CHARACTERS } from '../src/video/characters/specs.js';
import { subtitleBox, subtitlePlacement } from '../src/video/engine/EpisodeVideo.js';
import { faceOnScreen } from '../src/video/engine/faces.js';
import { sampleActor } from '../src/video/engine/sample.js';
import { parseEpisode, type EpisodeT } from '../src/video/engine/schema.js';
import { ScreenInserts } from '../src/video/engine/Screens.js';
import { checkEpisode } from '../src/video/engine/validate.js';
import { EMOTION_PARAMS } from '../src/video/rig/emotions.js';
import { POSE_HANDS, POSE_PARAMS } from '../src/video/rig/poses.js';
import { PALETTE_VALUES, SAFE } from '../src/video/style/tokens.js';

const raw = JSON.parse(readFileSync(path.join(PROJECT_ROOT, 'src/video/episodes/urgent-2347.json'), 'utf8'));
const ep = parseEpisode(raw);
const palette = new Set(PALETTE_VALUES.map((c) => c.toUpperCase()));
const colorsIn = (svg: string) => new Set([...svg.matchAll(/(?:fill|stroke)="(#[0-9A-Fa-f]{6})"/g)].map((m) => m[1]!.toUpperCase()));
const render = (el: React.ReactElement) => renderToStaticMarkup(<svg>{el}</svg>);
const clone = (): EpisodeT => structuredClone(ep);

describe('GENNADY VISUAL 2.0 — эталон «Срочно. 23:47»', () => {
  it('проходит проверку эпизода: 30–45 с, субтитры не закрывают лица', () => {
    const r = checkEpisode(raw);
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('первый кадр — конфликт: ночная спальня, телефон вибрирует, сообщение шефа', () => {
    const s = ep.scenes[0]!;
    expect(s.location).toBe('bedroom');
    expect(s.lighting).toBe('night');
    expect(s.props.find((p) => p.type === 'phone')!.params.vibrate![0]).toBeLessThan(0.5);
    expect(s.props.find((p) => p.type === 'message')!.params.text).toMatch(/Ты спишь/);
    expect(s.lines[0]).toMatchObject({ actor: 'boss', text: 'Ты спишь?' });
  });

  it('логика реплик: шеф спрашивает и даёт задачу, Геннадий отвечает и смотрит в камеру', () => {
    const lines = ep.scenes.flatMap((s) => s.lines);
    const by = (re: RegExp) => lines.find((l) => re.test(l.text))!.actor;
    expect(by(/Теперь уже нет/)).toBe('gennady');
    expect(by(/ещё не спишь/)).toBe('boss');
    expect(by(/вторую задачу/)).toBe('boss');
    expect(by(/ИИ я освоил/)).toBe('gennady');
    expect(by(/Не\u00a0беспокоить/)).toBe('gennady');
  });

  it('режиссура: разные крупности, вставки экранов, финал — будильник утром', () => {
    const zooms = ep.scenes.flatMap((s) => s.camera.map((c) => c.zoom));
    expect(Math.min(...zooms)).toBeLessThanOrEqual(1.3);
    expect(Math.max(...zooms)).toBeGreaterThanOrEqual(2.8); // сверхкрупный план
    const kinds = ep.scenes.flatMap((s) => s.screens.map((x) => x.kind));
    expect(kinds).toEqual(expect.arrayContaining(['phone', 'laptop']));
    const last = ep.scenes.at(-1)!;
    expect(last.lighting).toBe('morning');
    expect(last.screens[0]!.items.some((i) => i.kind === 'alarm')).toBe(true);
    expect(ep.cta.layout).toBe('overlay');
    // соседние сцены не повторяют один и тот же план
    for (let i = 1; i < ep.scenes.length; i++) {
      const a = ep.scenes[i - 1]!.camera[0]!;
      const b = ep.scenes[i]!.camera[0]!;
      expect(a.zoom === b.zoom && a.x === b.x && a.y === b.y && ep.scenes[i - 1]!.location === ep.scenes[i]!.location).toBe(false);
    }
  });

  it('сидя в кровати тело закрыто одеялом спереди (нет «обрезанного по пояс» героя)', () => {
    for (const s of ep.scenes) {
      const g = s.actors.find((a) => a.ref === 'gennady');
      if (!g || s.location !== 'bedroom') continue;
      expect(s.props.some((p) => p.type === 'blanket' && p.layer === 'front'), s.id).toBe(true);
    }
  });
});

describe('GENNADY VISUAL 2.0 — движок', () => {
  it('новые эмоции, поза и закрытые глаза рисуются палитрой; закрытый глаз — дуга, а не пустой круг', () => {
    for (const e of ['suspicious', 'embarrassed', 'nervousLaugh', 'despair', 'asleep'] as const) {
      const svg = render(<Character spec={CHARACTERS.gennady!} face={EMOTION_PARAMS[e]} pose={POSE_PARAMS.sitPhone} hands={POSE_HANDS.sitPhone} motion={STILL} uid="t" />);
      for (const c of colorsIn(svg)) expect(palette.has(c), `${e}: ${c}`).toBe(true);
    }
    const open = render(<Character spec={CHARACTERS.gennady!} face={EMOTION_PARAMS.neutral} pose={POSE_PARAMS.stand} hands={POSE_HANDS.stand} motion={STILL} uid="a" />);
    const shut = render(<Character spec={CHARACTERS.gennady!} face={EMOTION_PARAMS.asleep} pose={POSE_PARAMS.stand} hands={POSE_HANDS.stand} motion={STILL} uid="a" />);
    expect((shut.match(/clipPath id="a-eye-/g) ?? []).length).toBe(0);
    expect((open.match(/clipPath id="a-eye-/g) ?? []).length).toBe(2);
  });

  it('вставка телефона: уведомления появляются по времени, только палитра', () => {
    const s = ep.scenes[1]!;
    const sc = s.screens[0]!;
    const before = render(<ScreenInserts scene={s} t={sc.t + 0.15} />);
    const after = render(<ScreenInserts scene={s} t={sc.t + sc.d - 0.3} />);
    expect(before).toContain('Ты спишь?');
    expect(before).not.toContain('Алло???');
    expect(after).toContain('Алло???');
    for (const c of colorsIn(after)) expect(palette.has(c), c).toBe(true);
    expect(render(<ScreenInserts scene={s} t={0.2} />)).toBe('<svg></svg>');
  });

  it('первый ключ сцены — без перехода от нейтральной эмоции (спящий в первом кадре спит)', () => {
    const s = ep.scenes[0]!;
    const st = sampleActor(ep, s, s.actors[0]!, 0);
    expect(st.face.lidL).toBeCloseTo(EMOTION_PARAMS.asleep.lidL, 5);
    expect(st.rotate).toBe(82);
  });

  it('субтитры компактные, в безопасной зоне Shorts/Reels', () => {
    const long = 'Осталось освоить режим «Не\u00a0беспокоить» и ещё немного текста.';
    for (const top of [false, true]) {
      const b = subtitleBox(long, top);
      expect(b.y).toBeGreaterThanOrEqual(SAFE.top);
      expect(b.y + b.h).toBeLessThanOrEqual(SAFE.bottom);
      expect(b.x).toBeGreaterThanOrEqual(SAFE.left);
      expect(b.h).toBeLessThan(260);
    }
  });

  it('субтитр уходит наверх, если снизу закрывает лицо; если закрыт везде — ошибка проверки', () => {
    const e = clone();
    const s = e.scenes.find((x) => x.id === 's6-to-camera')!;
    const line = s.lines[1]!;
    expect(subtitlePlacement(e, s, line)).toEqual({ top: true, covers: false });
    // лицо крупно на весь кадр — закрыто и снизу, и сверху
    s.camera = [{ t: 0, zoom: 3, x: 600, y: 423, shake: 0, rotate: 0 }];
    s.actors[0]!.track[0]!.scale = 1.6;
    expect(faceOnScreen(e, s, 'gennady', line.t)!.r).toBeGreaterThan(900);
    expect(subtitlePlacement(e, s, line).covers).toBe(true);
    expect(checkEpisode(e).errors.some((x) => /закрывает лицо/.test(x))).toBe(true);
  });

  it('новые поля схемы: вставка экрана не может выйти за сцену', () => {
    const bad = structuredClone(raw);
    bad.scenes[1].screens[0].d = 30;
    expect(() => parseEpisode(bad)).toThrow();
  });
});
