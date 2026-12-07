import { type CharacterSpec, headCenterOf, headTopOf, specFor } from '../characters/specs.js';
import { sampleActor, sampleCamera } from './sample.js';
import type { EpisodeT, SceneT } from './schema.js';

/**
 * Где на экране лица персонажей (GENNADY VISUAL 2.0).
 * Нужна, чтобы субтитры и плашки не закрывали лица: позиция головы считается по ригу (поза «сидя» опускает корпус),
 * затем переводится в координаты кадра с учётом камеры (зум, сдвиг, наклон не учитывается — запас по радиусу).
 */

export interface Circle {
  x: number;
  y: number;
  r: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Окружность головы актёра в координатах кадра 1080×1920 в момент t сцены. */
export function faceOnScreen(ep: EpisodeT, scene: SceneT, actorRef: string, t: number): Circle | null {
  const actor = scene.actors.find((a) => a.ref === actorRef);
  if (!actor) return null;
  const s = sampleActor(ep, scene, actor, t);
  if (s.opacity < 0.5) return null;
  const spec = specFor(ep.cast.find((c) => c.id === actorRef)?.character ?? 'gennady', ep.look);
  const sitDrop = s.pose.sit * (spec.build.leg - 34) * 0.62 * (spec.look?.bodyY ?? 1);
  const headCenter = headCenterOf(spec) - sitDrop;
  const r0 = 200 * spec.build.headScale;
  // наклон персонажа (лежит) поворачивает вектор «ступни → голова»
  const a = (s.rotate * Math.PI) / 180;
  const wx = s.x + Math.sin(a) * headCenter * s.scale;
  const wy = s.y - Math.cos(a) * headCenter * s.scale;
  const cam = sampleCamera(scene, t);
  return { x: (wx - cam.x) * cam.zoom + 540, y: (wy - cam.y) * cam.zoom + 960, r: r0 * s.scale * cam.zoom };
}

/** Корпус и ноги актёра на экране (прямоугольник от подбородка до ступней) — субтитры не должны закрывать и их. */
export function bodyOnScreen(ep: EpisodeT, scene: SceneT, actorRef: string, t: number): Box | null {
  const face = faceOnScreen(ep, scene, actorRef, t);
  const actor = scene.actors.find((a) => a.ref === actorRef);
  if (!face || !actor) return null;
  const s = sampleActor(ep, scene, actor, t);
  const cam = sampleCamera(scene, t);
  const feetY = (s.y - cam.y) * cam.zoom + 960;
  const top = face.y + face.r * 0.8;
  if (feetY <= top) return null;
  return { x: face.x - face.r * 0.95, y: top, w: face.r * 1.9, h: feetY - top };
}

export function overlaps(c: Circle, b: Box): boolean {
  const nx = Math.max(b.x, Math.min(c.x, b.x + b.w));
  const ny = Math.max(b.y, Math.min(c.y, b.y + b.h));
  return (c.x - nx) ** 2 + (c.y - ny) ** 2 < c.r * c.r;
}

/** Лица в кадре в момент t (только видимые в пределах кадра). */
export function facesAt(ep: EpisodeT, scene: SceneT, t: number): Circle[] {
  return scene.actors
    .map((a) => faceOnScreen(ep, scene, a.ref, t))
    .filter((c): c is Circle => !!c && c.x + c.r > 0 && c.x - c.r < 1080 && c.y + c.r > 0 && c.y - c.r < 1920);
}

/**
 * Точка значка над головой («!», «z z», «…») в координатах сцены относительно ступней персонажа.
 * Значок всегда НАД головой на экране, в том числе у лежащего героя (раньше он уходил вбок — на часы у кровати).
 */
export function markAnchor(spec: CharacterSpec, scale: number, rotateDeg: number, sy = 1, sitDrop = 0): { x: number; y: number } {
  const headCenter = headCenterOf(spec) - sitDrop;
  const lift = headTopOf(spec) - headCenterOf(spec);
  const a = (rotateDeg * Math.PI) / 180;
  return { x: (Math.sin(a) * headCenter + 70 * Math.cos(a)) * scale, y: (-Math.cos(a) * headCenter * sy - lift) * scale };
}
