import { blockActive, blockBox, fittedBlockHeight, textLayoutProblems } from '../video/engine/Blocks.js';
import { formatNumber, rectsOverlap } from '../video/engine/EpisodeVideo.js';
import { facesAt, overlaps, type Box, type Circle } from '../video/engine/faces.js';
import { layoutCaption, layoutCounter, textWidth } from '../video/engine/layout.js';
import { EXPERT_SUB, linePhrases, phraseLines } from '../video/engine/phrases.js';
import { checkEpisode } from '../video/engine/validate.js';
import type { EpisodeT, SceneT } from '../video/engine/schema.js';
import { SAFE } from '../video/style/tokens.js';

export function visualLayoutProblems(episode: EpisodeT, options?: { geometryOnly?: boolean }): string[] {
  const checks = checkEpisode(episode, { deferDuration: options?.geometryOnly });
  const problems = new Set(options?.geometryOnly
    ? checks.errors.filter((error) => /субтитр|закрывает лицо|безопасн\p{L}* зон|обрезается по краю/u.test(error))
    : checks.errors);
  for (const scene of episode.scenes) {
    if (episode.subtitles.enabled && episode.subtitles.style === 'expert') {
      for (const line of scene.lines) {
        const phrases = linePhrases(line);
        if (phrases.some((phrase) => phraseLines(phrase.text).some((text) => textWidth(text, EXPERT_SUB.fontSize) + 16 > SAFE.right - SAFE.left))) {
          problems.add(`${scene.id}: строка субтитра выходит за безопасные поля кадра`);
        }
      }
    }
    const visible = overlays(scene).map((item) => ({ ...item, box: item.box() }));
    for (const { id, box } of visible) {
      if (!contains(safeBox, box)) {
        problems.add(`${scene.id}: блок ${id} выходит за безопасную зону`);
      }
    }
    for (const block of scene.blocks) {
      for (const problem of textLayoutProblems(block)) problems.add(`${scene.id}: ${block.id} — ${problem}`);
    }
    for (let frame = 0; frame < Math.ceil(scene.duration * 30); frame++) {
      const t = frame / 30;
      const active = visible.filter((item) => item.on(t));
      if (!active.length) continue;
      const faces = facesAt(episode, scene, t);
      for (const [index, { id, box, hasText }] of active.entries()) {
        if (faces.some((face) => overlaps(face, box))) problems.add(`${scene.id}: графика ${id} перекрывает лицо персонажа`);
        for (const next of active.slice(index + 1)) {
          if ((hasText || next.hasText) && rectsOverlap(box, next.box)) {
            problems.add(`${scene.id}: текст или графика ${id} пересекается с ${next.id}`);
          }
        }
      }
    }
  }
  return [...problems];
}

const safeBox = { x: SAFE.left, y: SAFE.top, w: SAFE.right - SAFE.left, h: SAFE.bottom - SAFE.top };
const contains = (outer: Box, box: Box) =>
  box.x >= outer.x && box.y >= outer.y && box.x + box.w <= outer.x + outer.w && box.y + box.h <= outer.y + outer.h;

function overlays(scene: SceneT) {
  return [
    ...scene.blocks.map((block) => ({
      id: block.id, element: block, block, box: () => blockBox(block),
      hasText: !!(block.text || block.title || block.items.length),
      on: (t: number) => blockActive(block, t, scene.duration),
    })),
    ...scene.captions.map((caption, index) => ({
      id: `надпись ${index + 1}`, element: caption, block: undefined, hasText: true,
      box: () => {
        const area = layoutCaption(caption.text, caption.style, caption.x);
        const rad = Math.abs(area.rotate) * Math.PI / 180;
        const height = area.h * Math.cos(rad) + area.w * Math.sin(rad);
        return { x: area.left, y: caption.y - height / 2, w: area.right - area.left, h: height };
      },
      on: (t: number) => t >= caption.t && t <= caption.t + caption.d,
    })),
    ...scene.counters.map((counter, index) => ({
      id: `счётчик ${index + 1}`, element: counter, block: undefined, hasText: true,
      box: () => {
        const labels = [counter.from, counter.to].map((n) => `${counter.prefix}${formatNumber(n)}${counter.suffix}`);
        const area = layoutCounter(labels.sort((a, b) => b.length - a.length)[0]!, counter.x);
        return { x: area.left, y: counter.y - area.fs, w: area.right - area.left, h: area.fs * 1.2 };
      },
      on: (t: number) => t >= counter.t,
    })),
  ];
}

const padding = 24;
function axisPositions(origin: number, size: number, min: number, span: number, obstacles: [number, number][]) {
  const clamp = (x: number) => Math.max(min, Math.min(min + span - size, x));
  const edges = obstacles.flatMap(([start, end]) => [start - size - padding, end + padding]);
  return [...new Set([origin, min, min + (span - size) / 2, min + span - size, ...edges].map(clamp))];
}

function faceEnvelope(faces: Circle[]): Box[] {
  if (!faces.length) return [];
  const x = Math.min(...faces.map((f) => f.x - f.r));
  const y = Math.min(...faces.map((f) => f.y - f.r));
  return [{ x, y, w: Math.max(...faces.map((f) => f.x + f.r)) - x, h: Math.max(...faces.map((f) => f.y + f.r)) - y }];
}

function placeScene(episode: EpisodeT, scene: SceneT, simple: boolean) {
  const bounds = simple ? { ...safeBox, y: safeBox.y + padding, h: safeBox.h - 2 * padding - (episode.subtitles.enabled ? 235 : 0) } : safeBox;
  const frames = Array.from({ length: Math.ceil(scene.duration * 30) }, (_, frame) => facesAt(episode, scene, frame / 30));
  const placed: { box: Box; active: Set<number>; hasText: boolean }[] = [];
  const items = overlays(scene);
  for (const item of simple ? items.sort((a, b) => a.element.t - b.element.t) : items) {
    const { element, block } = item;
    const origin = { x: element.x, y: element.y };
    const active = new Set([...frames.keys()].filter((f) => item.on(f / 30)));
    const near = placed.filter((p) => (item.hasText || p.hasText) && [...active].some((frame) => p.active.has(frame))).map((p) => p.box);
    const faces = [...active].flatMap((frame) => frames[frame]!);
    const obstacles = [...near, ...faceEnvelope(faces)];
    const originalSize = block ? { w: block.w, h: block.h } : undefined;
    const freeEdges = obstacles.flatMap((box) => [box.x - padding, box.x + box.w + padding]).filter((x) => x > bounds.x && x < bounds.x + bounds.w);
    const availableWidths = freeEdges.flatMap((edge) => [edge - bounds.x, bounds.x + bounds.w - edge]).filter((w) => w >= 80);
    const widths = block ? new Set([Math.min(block.w, bounds.w), bounds.w - 2 * padding, bounds.w, ...((block.type === 'headline' || block.type === 'icons' || block.type === 'card') ? availableWidths.map(Math.floor) : [])]) : [undefined];
    let best: { x: number; y: number; w?: number; h?: number; score: number } | undefined;
    for (const width of widths) {
      Object.assign(element, origin);
      if (block && width !== undefined) {
        block.w = width;
        const required = fittedBlockHeight(block);
        block.h = required !== undefined
          ? Math.max(simple ? 40 : Math.min(originalSize!.h, bounds.h), required)
          : Math.min(originalSize!.h, bounds.h);
        if (textLayoutProblems(block).length) continue;
      }
      const initial = item.box();
      // Подписи и счётчики могут менять кегль при приближении к краю.
      element.x = 540;
      const centered = item.box();
      const candidatesX = axisPositions(initial.x, centered.w, bounds.x, bounds.w, obstacles.map((b) => [b.x, b.x + b.w]));
      const candidatesY = axisPositions(initial.y, centered.h, bounds.y, bounds.h, obstacles.map((b) => [b.y, b.y + b.h]));
      for (const left of candidatesX) {
        for (const top of candidatesY) {
          element.x = left + 540 - centered.x;
          element.y = top + origin.y - centered.y;
          const box = item.box();
          if (!contains(bounds, box) || near.some((b) => rectsOverlap(b, box)) || faces.some((f) => overlaps(f, box))) continue;
          const movement = Math.abs(origin.x - element.x) + Math.abs(origin.y - element.y);
          const resize = block ? Math.abs(block.w - originalSize!.w) / 2 + Math.abs(block.h - originalSize!.h) / 4 : 0;
          const score = simple ? box.y + Math.abs(element.x - 540) : movement + resize;
          if (!best || score < best.score) best = { x: element.x, y: element.y, ...(block ? { w: block.w, h: block.h } : {}), score };
        }
      }
    }
    if (!best) return false;
    element.x = best.x;
    element.y = best.y;
    if (block) {
      block.w = best.w!;
      block.h = best.h!;
    }
    placed.push({ box: item.box(), active, hasText: item.hasText });
  }
  return true;
}

function simplifyScene(scene: SceneT): SceneT {
  const simple = structuredClone(scene);
  const lastTime = simple.camera.at(-1)!.t;
  simple.camera = simple.camera.map((key) => ({ ...key, x: 540, y: 960, zoom: key.t === lastTime && lastTime > 0 ? 1.02 : 1, rotate: 0, shake: 0 }));
  simple.transitionIn = 'cut';
  simple.gags = [];
  simple.effects = simple.effects.filter((effect) => effect.type !== 'flash');
  for (const [i, actor] of simple.actors.entries()) {
    const x = 540 + (i - (simple.actors.length - 1) / 2) * Math.min(250, 800 / simple.actors.length);
    actor.track = actor.track.map((key) => ({ ...key, x, y: 1360, scale: 0.42, rotate: 0, walk: false, pop: false }));
  }
  for (const block of simple.blocks) block.anim = 'fade';
  for (const caption of simple.captions) if (caption.style === 'stamp') caption.style = 'label';
  return simple;
}

/** CF-06.3: принудительное упрощение только указанных сцен (остальные и все реплики/тайминг не меняются). */
export function simplifyScenes(episode: EpisodeT, sceneIds: readonly string[]): EpisodeT {
  const result = structuredClone(episode);
  result.scenes = result.scenes.map((sc) => {
    if (!sceneIds.includes(sc.id)) return sc;
    const simple = simplifyScene(sc);
    return placeScene(result, simple, true) ? simple : sc;
  });
  return result;
}

/** Исправляет копию визуального слоя, сохраняя сценарий, реплики и тайминг. */
export function repairVisualLayout(episode: EpisodeT): EpisodeT {
  const result = structuredClone(episode);
  const problems = visualLayoutProblems(result, { geometryOnly: true });
  for (const [index, source] of episode.scenes.entries()) {
    if (!problems.some((issue) => issue.startsWith(`${source.id}:`))) continue;
    for (const simple of [false, true]) {
      const scene = simple ? simplifyScene(source) : structuredClone(source);
      if (!placeScene(result, scene, simple)) continue;
      result.scenes[index] = scene;
      if (!visualLayoutProblems(result, { geometryOnly: true }).some((issue) => issue.startsWith(`${scene.id}:`))) break;
      result.scenes[index] = structuredClone(source);
    }
  }
  return result;
}

export const VISUAL_LAYOUT_REVISION = 2;

export class VisualLayoutError extends Error {
  constructor(readonly phase: 'до озвучки' | 'после синхронизации' | 'до рендера', readonly problems: string[]) {
    super(`Композиция ${phase}: ${problems.join('; ')}`);
    this.name = 'VisualLayoutError';
  }
}

export function prepareVisualLayout(episode: EpisodeT, phase: 'до озвучки' | 'до рендера'): EpisodeT {
  const fixed = repairVisualLayout(episode);
  const problems = visualLayoutProblems(fixed, { geometryOnly: phase === 'до озвучки' });
  if (problems.length) throw new VisualLayoutError(phase, problems);
  return fixed;
}
