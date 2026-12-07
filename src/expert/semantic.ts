import type { EpisodeT, SceneT } from '../video/engine/schema.js';
import { linePhrases } from '../video/engine/phrases.js';

/**
 * CF-07.3: смысловая синхронизация графики и речи. Пункт на экране должен появляться, когда звучат его слова:
 * проверка находит пункт без опоры в речи сцены или с рассинхроном, исправление сдвигает время появления
 * на момент произнесения. Текст озвучки при этом не меняется — меняется только визуальный слой.
 */

const STEM = 5;
const stems = (text: string): string[] =>
  [...new Set((text.toLowerCase().match(/[а-яёa-z]{4,}/g) ?? []).map((w) => w.slice(0, Math.min(w.length, STEM))))];

interface Spoken {
  at: number;
  stem: string;
}

/** Слова реплик сцены с временем начала (внутри фразы — пропорционально числу символов). */
function spokenWords(scene: SceneT): Spoken[] {
  const out: Spoken[] = [];
  for (const line of scene.lines) {
    const ps = linePhrases(line);
    ps.forEach((p, i) => {
      const end = i + 1 < ps.length ? ps[i + 1]!.at : line.d;
      const len = Math.max(1, [...p.text].length);
      let pos = 0;
      for (const m of p.text.matchAll(/[А-Яа-яЁёA-Za-z]{4,}/g)) {
        const at = line.t + p.at + ((m.index ?? pos) / len) * Math.max(0.1, end - p.at);
        out.push({ at: Math.round(at * 1000) / 1000, stem: m[0].toLowerCase().slice(0, STEM) });
        pos = (m.index ?? pos) + m[0].length;
      }
    });
  }
  return out;
}

export interface ItemRef {
  sceneId: string;
  blockId: string;
  index: number;
  text: string;
  t: number;
  /** Когда звучат слова пункта (с от начала сцены); undefined — в речи сцены их нет. */
  spokenAt?: number;
}

function matchItem(words: Spoken[], text: string): number | undefined {
  const ss = stems(text);
  if (!ss.length) return undefined;
  // окно слов: ищем место, где подряд звучит больше всего слов пункта (а не первое попавшееся «письмо» в сцене)
  let best: { at: number; score: number } | undefined;
  for (let i = 0; i < words.length; i++) {
    if (!ss.includes(words[i]!.stem)) continue;
    const window = new Set(words.slice(i, i + ss.length + 2).map((w) => w.stem).filter((w) => ss.includes(w)));
    if (!best || window.size > best.score) best = { at: words[i]!.at, score: window.size };
  }
  if (!best || best.score * 2 < ss.length) return undefined;
  return best.at;
}

export function itemRefs(episode: EpisodeT): ItemRef[] {
  const refs: ItemRef[] = [];
  for (const scene of episode.scenes) {
    const words = spokenWords(scene);
    for (const block of scene.blocks) {
      if (block.type === 'aiChat') continue; // ответ ИИ — демонстрация, а не пересказ речи
      block.items.forEach((item, index) => {
        if (!item.text) return;
        const spokenAt = matchItem(words, item.text);
        refs.push({ sceneId: scene.id, blockId: block.id, index, text: item.text, t: item.t, ...(spokenAt !== undefined ? { spokenAt } : {}) });
      });
    }
  }
  return refs;
}

export const EARLY_SEC = 0.35;
export const LATE_SEC = 1.4;

/** Проблемы соответствия: «нет в речи», «раньше речи», «позже речи». Пустой список — графика совпадает со смыслом. */
export function semanticSyncProblems(episode: EpisodeT): string[] {
  const problems: string[] = [];
  for (const r of itemRefs(episode)) {
    if (r.spokenAt === undefined) problems.push(`${r.sceneId}: пункт «${r.text}» (${r.blockId}) не связан с речью сцены`);
    else if (r.t < r.spokenAt - EARLY_SEC) problems.push(`${r.sceneId}: пункт «${r.text}» появляется на ${(r.spokenAt - r.t).toFixed(1)} с раньше, чем звучат его слова`);
    else if (r.t > r.spokenAt + LATE_SEC) problems.push(`${r.sceneId}: пункт «${r.text}» запаздывает на ${(r.t - r.spokenAt).toFixed(1)} с после его слов`);
  }
  return problems;
}

export interface SyncRepair {
  episode: EpisodeT;
  changes: { sceneId: string; blockId: string; text: string; from: number; to: number }[];
}

/** Привязывает пункты к моментам, когда звучат их слова. Реплики и озвучка не меняются; пункты без опоры в речи не трогаются. */
export function repairSemanticSync(episode: EpisodeT): SyncRepair {
  const result = structuredClone(episode);
  const changes: SyncRepair['changes'] = [];
  for (const scene of result.scenes) {
    const words = spokenWords(scene);
    for (const block of scene.blocks) {
      if (block.type === 'aiChat') continue;
      for (const item of block.items) {
        if (!item.text) continue;
        const at = matchItem(words, item.text);
        if (at === undefined) continue;
        if (item.t >= at - EARLY_SEC && item.t <= at + LATE_SEC) continue;
        const to = Math.round(Math.max(block.t + 0.05, Math.min(scene.duration - 0.4, at - 0.05)) * 1000) / 1000;
        changes.push({ sceneId: scene.id, blockId: block.id, text: item.text, from: item.t, to });
        item.t = to;
      }
    }
  }
  return { episode: result, changes };
}
