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

export interface LineTiming {
  /** Индексы сцены и реплики в исходном эпизоде. */
  scene: number;
  line: number;
  /** Длительность озвучки, с. */
  durationSec: number;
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

export function retimeEpisode(ep: EpisodeT, timings: LineTiming[], opts: { pauseScale?: number } = {}): { episode: EpisodeT; lines: RetimedLine[] } {
  const k = opts.pauseScale ?? 1;
  const out = structuredClone(ep);
  const lines: RetimedLine[] = [];
  let sceneStart = 0;
  out.scenes.forEach((scene, si) => {
    const orig = ep.scenes[si]!;
    const order = orig.lines.map((l, li) => ({ l, li })).sort((a, b) => a.l.t - b.l.t);
    const anchors: Anchor[] = [[0, 0]];
    let cursor = order.length ? Math.min(Math.max(order[0]!.l.t, PAUSE.lead), 1.0) : 0;
    let prevSpeaker: string | undefined;
    order.forEach(({ l, li }, idx) => {
      const tm = timings.find((x) => x.scene === si && x.line === li);
      const dur = tm ? tm.durationSec : l.d;
      if (idx > 0) {
        let gap = PAUSE.base;
        if (prevSpeaker && prevSpeaker !== l.actor) gap += PAUSE.speakerChange * k;
        if (idx === order.length - 1 && order.length > 1 && isCloseup(orig, l.t)) gap += PAUSE.punch * k;
        cursor += gap;
      }
      const start = r3(cursor);
      anchors.push([l.t, start], [l.t + l.d, r3(start + dur)]);
      const target = scene.lines[li]!;
      target.t = start;
      target.d = r3(dur + PAUSE.hold);
      lines.push({ scene: si, line: li, durationSec: dur, sceneT: start, startSec: r3(sceneStart + start) });
      cursor = start + dur;
      prevSpeaker = l.actor;
    });
    const origTail = Math.max(PAUSE.tail, orig.duration - (order.length ? Math.max(...order.map(({ l }) => l.t + l.d)) : 0));
    const newDuration = r3(order.length ? cursor + PAUSE.hold + Math.max(0.35, Math.min(origTail, 1.5) * Math.max(k, 0.4)) : orig.duration);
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
    if (scene.sfx) scene.sfx = scene.sfx.map((x) => ({ ...x, t: w(x.t) }));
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
