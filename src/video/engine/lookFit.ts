import type { LookId } from '../characters/specs.js';
import type { EpisodeT } from './schema.js';
import { visualLayoutProblems } from '../../qc/visualLayout.js';
import { checkEpisode } from './validate.js';

/**
 * CF-04: применение образа Геннадия к раскадровке с подгонкой кадра.
 * Крупная голова (образ А) может не оставить места субтитрам: тогда в этой сцене подбирается масштаб и высота
 * персонажей (±8–30 %, опускание до 300 px) — пропорции образа сохраняются, меняется только место в кадре.
 * Если подогнать не удалось, ролик остаётся в классическом образе, причина возвращается для отчёта.
 */
const FACE = /закрывает лицо|перекрывает лицо/;
/** Ошибки движка плюс геометрия графики относительно лиц (режиссёр CF-07.3 ставит графику вплотную к ведущему). */
const allErrors = (ep: EpisodeT) => [...checkEpisode(ep).errors, ...visualLayoutProblems(ep, { geometryOnly: true }).filter((e) => /перекрывает лицо/.test(e))];
/** Варианты подгонки по возрастанию вмешательства: масштаб в кадре и опускание персонажа (низ тела уходит за кадр, как у ведущего «по пояс»). */
const FITS: { k: number; dy: number }[] = [
  { k: 1.08, dy: 0 },
  { k: 0.88, dy: 0 },
  { k: 1.16, dy: 0 },
  { k: 1, dy: 160 },
  { k: 0.88, dy: 160 },
  { k: 0.78, dy: 0 },
  { k: 0.88, dy: 300 },
  { k: 0.78, dy: 240 },
  { k: 0.7, dy: 0 },
  { k: 0.7, dy: 260 },
];

function transform(s: EpisodeT['scenes'][number], f: { k: number; dy: number }): EpisodeT['scenes'][number] {
  return {
    ...s,
    actors: s.actors.map((a) => ({
      ...a,
      track: a.track.map((key, j) => {
        const out = { ...key };
        if (key.scale !== undefined) out.scale = Math.round(key.scale * f.k * 1000) / 1000;
        else if (j === 0) out.scale = Math.round(0.78 * f.k * 1000) / 1000;
        if (key.y !== undefined) out.y = Math.min(2400, key.y + f.dy);
        else if (j === 0) out.y = Math.min(2400, 1600 + f.dy);
        return out;
      }),
    })),
  };
}

const sceneErrors = (ep: EpisodeT, id: string, base: string[]) => allErrors(ep).filter((e) => !base.includes(e) && e.startsWith(`${id}:`));

export function applyLook(ep: EpisodeT, look: LookId | undefined): { episode: EpisodeT; look?: LookId; adjusted: string[]; fallback?: string } {
  if (!look || look === 'classic' || ep.look) return { episode: ep, adjusted: [] };
  const base = allErrors(ep);
  let cur: EpisodeT = { ...structuredClone(ep), look };
  const errs = allErrors(cur).filter((e) => !base.includes(e));
  if (!errs.length) return { episode: cur, look, adjusted: [] };
  if (errs.some((e) => !FACE.test(e))) return { episode: ep, adjusted: [], fallback: `образ не подходит раскадровке: ${errs.find((e) => !FACE.test(e))!.slice(0, 120)}` };
  const bad = [...new Set(errs.map((e) => e.split(':')[0]!))];
  const adjusted: string[] = [];
  for (const id of bad) {
    const idx = cur.scenes.findIndex((s) => s.id === id);
    const orig = cur.scenes[idx]!;
    let ok = false;
    for (const f of FITS) {
      const scenes = [...cur.scenes];
      scenes[idx] = transform(orig, f);
      const cand = { ...cur, scenes };
      if (!sceneErrors(cand, id, base).length) {
        cur = cand;
        adjusted.push(`${id} (×${f.k}${f.dy ? `, ниже на ${f.dy}` : ''})`);
        ok = true;
        break;
      }
    }
    if (!ok) return { episode: ep, adjusted: [], fallback: `образ не помещается в кадр сцены ${id}` };
  }
  return { episode: cur, look, adjusted };
}
