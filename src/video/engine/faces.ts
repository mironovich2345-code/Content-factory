import { CHARACTERS } from '../characters/specs.js';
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
  const spec = CHARACTERS[ep.cast.find((c) => c.id === actorRef)?.character ?? 'gennady']!;
  const sitDrop = s.pose.sit * (spec.build.leg - 34) * 0.62;
  const headCenter = (spec.species === 'rabbit' ? 1050 : 900) - sitDrop;
  const r0 = 200 * spec.build.headScale;
  // наклон персонажа (лежит) поворачивает вектор «ступни → голова»
  const a = (s.rotate * Math.PI) / 180;
  const wx = s.x + Math.sin(a) * headCenter * s.scale;
  const wy = s.y - Math.cos(a) * headCenter * s.scale;
  const cam = sampleCamera(scene, t);
  return { x: (wx - cam.x) * cam.zoom + 540, y: (wy - cam.y) * cam.zoom + 960, r: r0 * s.scale * cam.zoom };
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
