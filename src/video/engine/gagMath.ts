import type { SceneT } from './schema.js';
import { EMOTION_PARAMS, type FaceParams, mixFace } from '../rig/emotions.js';

/**
 * GENNADY 3.1: математика гэгов (чистые функции, без React — проверяются тестами).
 * Огибающая: быстрая атака с перелётом (комедийный «пинок»), удержание, мягкий спад в конце.
 */
export type GagT = NonNullable<SceneT['gags']>[number];

export function gagEnvelope(age: number, d: number, attack = 0.18, release = 0.3): number {
  if (age < 0 || age > d) return 0;
  if (age < attack) {
    const k = age / attack;
    // перелёт на 15 % — «пружина»
    return Math.sin(k * Math.PI * 0.5) * (1 + 0.15 * Math.sin(k * Math.PI));
  }
  const rel = Math.min(release, d * 0.4);
  if (age > d - rel) return Math.max(0, (d - age) / rel);
  // лёгкое покачивание на удержании
  return 1 + 0.04 * Math.sin((age - attack) * 9);
}

export const activeGags = (scene: SceneT, t: number) => (scene.gags ?? []).filter((g) => t >= g.t && t <= g.t + g.d);

/** Влияние гэгов на персонажа: голова, масштаб, сплющивание, лицо. */
export interface ActorGagEffect {
  headMul: number;
  scaleMul: number;
  squash: number;
  face?: (f: FaceParams) => FaceParams;
}

const JAW: FaceParams = { ...EMOTION_PARAMS.surprised, mouthOpen: 1, mouthWidth: 0.9, eyeScale: 1.75, pupil: 0.35, browLiftL: -46, browLiftR: -46 };
const STEAM: FaceParams = { ...EMOTION_PARAMS.outraged, flush: 1 };

export function actorGagEffect(scene: SceneT, ref: string, t: number): ActorGagEffect {
  const out: ActorGagEffect = { headMul: 1, scaleMul: 1, squash: 0 };
  const faces: { face: FaceParams; k: number }[] = [];
  for (const g of activeGags(scene, t)) {
    if (g.actor !== ref) continue;
    const e = gagEnvelope(t - g.t, g.d);
    switch (g.type) {
      case 'inflateHead':
        out.headMul *= 1 + 0.9 * e * g.scale;
        break;
      case 'shrink':
        out.scaleMul *= 1 - 0.62 * Math.min(1, e);
        break;
      case 'weight': {
        // гиря падает за 0,3 с, затем персонаж сплющен
        const hit = t - g.t - 0.3;
        if (hit > 0) out.squash = Math.max(out.squash, 0.38 * gagEnvelope(hit, g.d - 0.3, 0.08));
        break;
      }
      case 'jawDrop':
        faces.push({ face: JAW, k: Math.min(1, e) });
        break;
      case 'steam':
        faces.push({ face: STEAM, k: Math.min(1, e) });
        break;
      case 'sweatRain':
        faces.push({ face: EMOTION_PARAMS.scared, k: Math.min(1, e) });
        break;
      default:
        break;
    }
  }
  if (faces.length) {
    const top = faces.sort((a, b) => b.k - a.k)[0]!;
    out.face = (f) => mixFace(f, top.face, top.k);
  }
  return out;
}
