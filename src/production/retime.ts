import type { EpisodeT, SceneT } from '../video/engine/schema.js';

/**
 * Синхронизация сцен с фактической длительностью реплик (CF-03.3).
 *
 * Реплики в сцене идут строго друг за другом: начало = конец предыдущей + пауза. Паузы:
 *  - базовая 0,25 с;
 *  - смена говорящего (реакция собеседника) — +0,3 с;
 *  - перед последней репликой сцены на крупном плане (поворот, панчлайн) — +0,45 с (комедийная пауза).
 * Всё остальное в сцене (камера, ключи персонажей, предметы, надписи, счётчики, эффекты) переносится кусочно-линейным
 * отображением времени по опорным точкам реплик, поэтому мимика и действия остаются привязаны к своим репликам.
 * Субтитры = реплики: показываются ровно на время звучания (+0,15 с удержания), рот анимируется по огибающей речи.
 */

export const PAUSE = { base: 0.25, speakerChange: 0.3, punch: 0.45, hold: 0.15, lead: 0.35, tail: 0.6 } as const;
/**
 * GENNADY 3.0: рассказчик говорит связно и энергично — короткие паузы между фразами, сцены стыкуются без «хвостов».
 * Комедийные паузы задаются в сценарии явно (line.pauseBefore).
 */
export const PAUSE_EXPERT = { base: 0.16, speakerChange: 0.25, punch: 0.3, hold: 0.1, lead: 0.06, tail: 0.1 } as const;

export interface LineTiming {
  /** Индексы сцены и реплики в исходном эпизоде. */
  scene: number;
  line: number;
  /** Длительность озвучки, с. */
  durationSec: number;
  /** Смысловые фразы субтитров со смещением от начала реплики (из выравнивания по озвучке). */
  phrases?: { text: string; at: number }[];
}

export interface RetimedLine extends LineTiming {
  /** Абсолютное время начала реплики в ролике, с. */
  startSec: number;
  /** Начало относительно сцены. */
  sceneT: number;
}

type Anchor = [number, number];

/** Кусочно-линейное отображение времени по возрастающим опорным точкам. */
export function warp(anchors: Anchor[], t: number): number {
  if (t <= anchors[0]![0]) return anchors[0]![1] + (t - anchors[0]![0]);
  for (let i = 1; i < anchors.length; i++) {
    const [a0, b0] = anchors[i - 1]!;
    const [a1, b1] = anchors[i]!;
    if (t <= a1) return a1 === a0 ? b1 : b0 + ((t - a0) / (a1 - a0)) * (b1 - b0);
  }
  const [aL, bL] = anchors.at(-1)!;
  return bL + (t - aL);
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

function isCloseup(scene: SceneT, t: number): boolean {
  const before = [...scene.camera].filter((k) => k.t <= t + 0.05).at(-1);
  return !!before && before.zoom >= 1.5;
}

/**
 * Моменты действия сцены без речи (Visual 2.0): ключи персонажей, предметы, вибрация, вставки экранов, свет, эффекты,
 * надписи, звуки, смена плана. Промежуток между репликами, в котором есть действие, не сжимается до паузы —
 * иначе уведомления на телефоне или набор текста на ноутбуке «схлопнулись» бы.
 */
export function sceneEventTimes(scene: SceneT): number[] {
  const ts: number[] = [];
  for (const a of scene.actors) for (const k of a.track) ts.push(k.t);
  for (const p of scene.props) {
    ts.push(p.appear.t);
    if (p.disappear) ts.push(p.disappear.t);
    if (p.params.alertAt !== undefined) ts.push(p.params.alertAt);
    ts.push(...(p.params.vibrate ?? []));
  }
  for (const sc of scene.screens ?? []) ts.push(sc.t, sc.t + sc.d, ...sc.items.map((i) => i.t), ...(sc.vibrate ?? []));
  for (const g of scene.glows ?? []) ts.push(g.t);
  for (const b of scene.blocks ?? []) ts.push(b.t, ...b.items.map((i) => i.t), ...b.highlight.map((h) => h.t));
  for (const e of scene.effects) ts.push(e.t);
  for (const g of scene.gags ?? []) ts.push(g.t, g.t + g.d);
  for (const c of scene.captions) ts.push(c.t);
  for (const c of scene.counters) ts.push(c.t);
  for (const x of scene.sfx ?? []) ts.push(x.t);
  for (const c of scene.camera) if (c.t > 0.01 && c.t < scene.duration - 0.01) ts.push(c.t);
  return ts.filter((t) => t > 0.01 && t < scene.duration - 0.01).sort((a, b) => a - b);
}

/** Минимальная длительность финала с призывом, с (совпадает с проверкой движка 4–7 с). */
export const CTA_READABLE_MIN = 4.05;

export function retimeEpisode(ep: EpisodeT, timings: LineTiming[], opts: { pauseScale?: number } = {}): { episode: EpisodeT; lines: RetimedLine[] } {
  const k = opts.pauseScale ?? 1;
  const P = ep.kind === 'expert' ? PAUSE_EXPERT : PAUSE;
  const out = structuredClone(ep);
  const lines: RetimedLine[] = [];
  let sceneStart = 0;
  out.scenes.forEach((scene, si) => {
    const orig = ep.scenes[si]!;
    const order = orig.lines.map((l, li) => ({ l, li })).sort((a, b) => a.l.t - b.l.t);
    const anchors: Anchor[] = [[0, 0]];
    const events = sceneEventTimes(orig);
    const hasAction = (a: number, b: number) => events.some((t) => t > a + 0.05 && t < b - 0.05);
    // действие без слов сохраняет свою длительность; при нехватке места (k < 1) сжимается не более чем до 60 %
    const act = (span: number) => r3(span * Math.max(0.6, Math.min(1, k)));
    let cursor = order.length ? Math.min(Math.max(order[0]!.l.t, P.lead), 1.0) : 0;
    if (order.length && hasAction(0, order[0]!.l.t)) cursor = Math.max(cursor, act(order[0]!.l.t));
    let prevSpeaker: string | undefined;
    order.forEach(({ l, li }, idx) => {
      const tm = timings.find((x) => x.scene === si && x.line === li);
      const dur = tm ? tm.durationSec : l.d;
      if (idx > 0) {
        let gap: number = P.base;
        if (prevSpeaker && prevSpeaker !== l.actor) gap += P.speakerChange * k;
        if (idx === order.length - 1 && order.length > 1 && isCloseup(orig, l.t)) gap += P.punch * k;
        const prev = order[idx - 1]!.l;
        const og = l.t - (prev.t + prev.d);
        if (og > 0 && hasAction(prev.t + prev.d, l.t)) gap = Math.max(gap, act(og));
        cursor += gap;
      }
      if (l.pauseBefore) {
        // управляемая пауза рассказчика (комедийная): сжимается вместе с остальными паузами
        cursor += l.pauseBefore * Math.max(k, 0.5);
      }
      const start = r3(cursor);
      anchors.push([l.t, start], [l.t + l.d, r3(start + dur)]);
      const target = scene.lines[li]!;
      target.t = start;
      target.d = r3(dur + P.hold);
      if (tm?.phrases) target.phrases = tm.phrases;
      lines.push({ scene: si, line: li, durationSec: dur, sceneT: start, startSec: r3(sceneStart + start) });
      cursor = start + dur;
      prevSpeaker = l.actor;
    });
    const origTail = Math.max(P.tail, orig.duration - (order.length ? Math.max(...order.map(({ l }) => l.t + l.d)) : 0));
    let newDuration = r3(
      order.length ? cursor + P.hold + (ep.kind === 'expert' ? Math.max(P.tail, Math.min(origTail, 2) * Math.max(k, 0.6)) : Math.max(0.35, Math.min(origTail, 1.5) * Math.max(k, 0.4))) : orig.duration,
    );
    if (order.length) {
      // действие после последней реплики (вставка экрана, реакция) переносится без сжатия
      const lastEnd = Math.max(...order.map(({ l }) => l.t + l.d));
      const after = events.filter((t) => t > lastEnd + 0.05);
      if (after.length) {
        const span = Math.max(...after) - lastEnd;
        anchors.push([lastEnd + span, r3(cursor + act(span))]);
        newDuration = Math.max(newDuration, r3(cursor + act(span) + Math.min(Math.max(0.3, orig.duration - lastEnd - span), 1.0)));
      }
    }
    // CF-07.1: финал с призывом показывается не короче читаемого минимума — надпись удерживается, пауз в речь не добавляется
    if (ep.kind === 'expert' && scene.mode === 'cta') newDuration = Math.max(newDuration, CTA_READABLE_MIN);
    anchors.push([orig.duration, newDuration]);
    // опорные точки должны возрастать по исходному времени
    const mono: Anchor[] = [];
    for (const a of anchors.sort((x, y) => x[0] - y[0] || x[1] - y[1])) if (!mono.length || (a[0] >= mono.at(-1)![0] && a[1] >= mono.at(-1)![1])) mono.push(a);
    const w = (t: number) => r3(Math.min(newDuration, Math.max(0, warp(mono, t))));
    scene.duration = newDuration;
    scene.camera = scene.camera.map((k) => ({ ...k, t: w(k.t) }));
    // ключи камеры должны строго возрастать
    for (let i = 1; i < scene.camera.length; i++) if (scene.camera[i]!.t <= scene.camera[i - 1]!.t) scene.camera[i]!.t = r3(scene.camera[i - 1]!.t + 0.01);
    scene.actors = scene.actors.map((a) => ({ ...a, track: a.track.map((k) => ({ ...k, t: w(k.t) })) }));
    scene.props = scene.props.map((p) => ({
      ...p,
      appear: { ...p.appear, t: w(p.appear.t) },
      ...(p.disappear ? { disappear: { ...p.disappear, t: w(p.disappear.t) } } : {}),
      params: {
        ...p.params,
        ...(p.params.progressStart !== undefined ? { progressStart: w(p.params.progressStart) } : {}),
        ...(p.params.progressEnd !== undefined ? { progressEnd: w(p.params.progressEnd) } : {}),
        ...(p.params.alertAt !== undefined ? { alertAt: w(p.params.alertAt) } : {}),
      },
    }));
    scene.captions = scene.captions.map((c) => {
      const t0 = w(c.t);
      return { ...c, t: t0, d: Math.max(0.3, r3(w(c.t + c.d) - t0)) };
    });
    scene.counters = scene.counters.map((c) => {
      const t0 = w(c.t);
      return { ...c, t: t0, d: Math.max(0.2, r3(w(c.t + c.d) - t0)) };
    });
    scene.effects = scene.effects.map((e) => ({ ...e, t: w(e.t) }));
    // GENNADY 3.1: гэги следуют за речью, длительность — по пересчитанному концу
    if (scene.gags) scene.gags = scene.gags.map((g) => {
      const t0 = w(g.t);
      return { ...g, t: t0, d: Math.max(0.4, r3(w(g.t + g.d) - t0)) };
    });
    if (scene.sfx) scene.sfx = scene.sfx.map((x) => ({ ...x, t: w(x.t) }));
    // Visual 2.0: вибрация предметов, вставки экранов (с уведомлениями внутри), пятна света
    scene.props = scene.props.map((p) => (p.params.vibrate ? { ...p, params: { ...p.params, vibrate: p.params.vibrate.map(w) } } : p));
    scene.screens = scene.screens.map((sc) => {
      const t0 = w(sc.t);
      const t1 = Math.max(t0 + 0.3, w(sc.t + sc.d));
      return { ...sc, t: t0, d: r3(Math.min(newDuration, t1) - t0), items: sc.items.map((i) => ({ ...i, t: Math.min(w(i.t), r3(t1 - 0.05)) })), ...(sc.vibrate ? { vibrate: sc.vibrate.map(w) } : {}) };
    });
    // GENNADY 3.0: графические блоки и их элементы следуют за речью
    scene.blocks = scene.blocks.map((b) => {
      const t0 = w(b.t);
      return {
        ...b,
        t: t0,
        ...(b.d !== undefined ? { d: Math.max(0.2, r3(w(b.t + b.d) - t0)) } : {}),
        items: b.items.map((it) => ({ ...it, t: w(it.t), ...(it.done !== undefined ? { done: w(it.done) } : {}) })),
        highlight: b.highlight.map((h) => ({ ...h, t: w(h.t) })),
      };
    });
    scene.glows = scene.glows.map((g) => {
      const t0 = w(g.t);
      return { ...g, t: t0, ...(g.d !== undefined ? { d: Math.max(0.1, r3(w(g.t + g.d) - t0)) } : {}) };
    });
    sceneStart += newDuration;
  });
  return { episode: out, lines };
}

/** Проверка: реплики не перекрываются и не обрезаны концом сцены. */
export function checkSpeechLayout(ep: EpisodeT, lines: RetimedLine[]): string[] {
  const errors: string[] = [];
  const sorted = [...lines].sort((a, b) => a.startSec - b.startSec);
  for (let i = 1; i < sorted.length; i++) {
    const p = sorted[i - 1]!;
    if (sorted[i]!.startSec < p.startSec + p.durationSec - 1e-6) errors.push(`реплики перекрываются: сцена ${p.scene + 1}, реплика ${p.line + 1} и следующая`);
  }
  for (const l of lines) {
    const sc = ep.scenes[l.scene]!;
    if (l.sceneT + l.durationSec > sc.duration + 1e-6) errors.push(`реплика обрезана концом сцены ${l.scene + 1}`);
  }
  return errors;
}

/**
 * Проверка (Visual 2.0): после переноса времени экраны, уведомления, вибрация и свет остаются внутри своей сцены,
 * уведомления — внутри окна вставки и в исходном порядке.
 */
export function checkTimedVisuals(orig: EpisodeT, ep: EpisodeT): string[] {
  const errors: string[] = [];
  ep.scenes.forEach((s, si) => {
    const o = orig.scenes[si]!;
    const end = s.duration + 1e-6;
    s.screens.forEach((sc, k) => {
      if (sc.t < 0 || sc.t + sc.d > end) errors.push(`${s.id}: вставка экрана ${k + 1} выходит за сцену`);
      const its = sc.items.map((i) => i.t);
      if (its.some((t) => t < sc.t - 1e-6 || t > sc.t + sc.d + 1e-6)) errors.push(`${s.id}: уведомление вне окна вставки экрана`);
      const origOrder = o.screens[k]!.items.map((i, n) => [i.t, n] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
      for (let n = 1; n < origOrder.length; n++) if (its[origOrder[n]!]! < its[origOrder[n - 1]!]! - 1e-6) errors.push(`${s.id}: порядок уведомлений нарушен`);
    });
    for (const p of s.props) {
      if ((p.params.vibrate ?? []).some((t) => t < 0 || t > end)) errors.push(`${s.id}: вибрация ${p.id} вне сцены`);
      if (p.appear.t > end) errors.push(`${s.id}: ${p.id} появляется после конца сцены`);
    }
    for (const g of s.glows) if (g.t > end) errors.push(`${s.id}: свет включается после конца сцены`);
  });
  return errors;
}
