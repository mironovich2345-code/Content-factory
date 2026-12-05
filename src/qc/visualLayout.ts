import { blockActive, blockBox, textLayoutProblems } from '../video/engine/Blocks.js';
import { formatNumber, rectsOverlap } from '../video/engine/EpisodeVideo.js';
import { facesAt, overlaps } from '../video/engine/faces.js';
import { layoutCaption, layoutCounter, textWidth } from '../video/engine/layout.js';
import { EXPERT_SUB, linePhrases, phraseLines } from '../video/engine/phrases.js';
import { checkEpisode } from '../video/engine/validate.js';
import type { EpisodeT } from '../video/engine/schema.js';
import { SAFE } from '../video/style/tokens.js';

export function visualLayoutProblems(episode: EpisodeT): string[] {
  const problems = new Set(checkEpisode(episode).errors);
  for (const scene of episode.scenes) {
    if (episode.subtitles.enabled && episode.subtitles.style === 'expert') {
      for (const line of scene.lines) {
        const phrases = linePhrases(line);
        if (phrases.some((phrase) => phraseLines(phrase.text).some((text) => textWidth(text, EXPERT_SUB.fontSize) + 16 > SAFE.right - SAFE.left))) {
          problems.add(`${scene.id}: строка субтитра выходит за безопасные поля кадра`);
        }
      }
    }
    const visible = [
      ...scene.blocks.map((block) => ({ id: block.id, box: blockBox(block), hasText: !!(block.text || block.title || block.items.length),
        on: (t: number) => blockActive(block, t, scene.duration) })),
      ...scene.captions.map((caption, index) => {
        const area = layoutCaption(caption.text, caption.style, caption.x);
        return { id: `надпись ${index + 1}`, hasText: true, box: { x: area.left, y: caption.y - area.h / 2, w: area.right - area.left, h: area.h },
          on: (t: number) => t >= caption.t && t <= caption.t + caption.d };
      }),
      ...scene.counters.map((counter, index) => {
        const labels = [counter.from, counter.to].map((n) => `${counter.prefix}${formatNumber(n)}${counter.suffix}`);
        const area = layoutCounter(labels.sort((a, b) => b.length - a.length)[0]!, counter.x);
        return { id: `счётчик ${index + 1}`, hasText: true, box: { x: area.left, y: counter.y - area.fs, w: area.right - area.left, h: area.fs * 1.2 },
          on: (t: number) => t >= counter.t };
      }),
    ];
    for (const { id, box } of visible) {
      if (box.x < SAFE.left || box.y < SAFE.top || box.x + box.w > SAFE.right || box.y + box.h > SAFE.bottom) {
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

/** Предпочитает исходную композицию и переставляет только элементы сцены с ошибками. */
export function repairAp4Layout(episode: EpisodeT): EpisodeT {
  const result = structuredClone(episode);
  for (const scene of result.scenes) {
    const count = () => visualLayoutProblems({ ...result, scenes: [scene] }).filter((issue) => issue.startsWith(`${scene.id}:`)).length;
    let remaining = count();
    if (!remaining) continue;
    for (const element of [...scene.blocks, ...scene.captions, ...scene.counters]) {
      const { x, y } = element;
      const size = 'w' in element ? { w: element.w, h: element.h } : {};
      const sizes = 'w' in element ? [size, {
        w: Math.min(SAFE.right - SAFE.left, Math.max(element.w, 800)),
        h: Math.max(element.h, 230),
      }] : [size];
      let best = { ...size, x, y };
      const positions = [{ x, y }, ...[y, 350, 520, 780, 1080, 1290].flatMap((y) => [540, 350, 730].map((x) => ({ x, y })))];
      for (const candidate of sizes.flatMap((dimensions) => positions.map((position) => ({ ...dimensions, ...position })))) {
        Object.assign(element, candidate);
        const issues = count();
        if (issues < remaining) {
          remaining = issues;
          best = candidate;
        }
        if (!remaining) break;
      }
      Object.assign(element, best);
      if (!remaining) break;
    }
  }
  return result;
}
