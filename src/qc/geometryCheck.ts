import type { EpisodeT } from '../video/engine/schema.js';
import { sceneStarts } from '../video/engine/sample.js';
import { linePhrases } from '../video/engine/phrases.js';
import { expertPlacement } from '../video/engine/EpisodeVideo.js';
import { SAFE_BOX, safeZoneBrief, subtitleInk, zoneViolations, type Box } from '../video/engine/safeZones.js';
import type { QcIssue } from './types.js';

/** Инструментальное измерение субтитра на кадре выборки (CF-07.3.2): координаты считаются тем же кодом, что рисует движок. */
export interface SubtitleMeasure {
  t: number;
  sceneId: string;
  text: string;
  pos: string;
  ink: Box;
  /** Запас до границ безопасной зоны, px (отрицательный — нарушение). */
  margin: { top: number; bottom: number; left: number; right: number };
  inside: boolean;
}

const SUBTITLE_WORDS = /субтитр|подпис|caption|subtitle|текст реплики/i;

export function measureSubtitles(ep: EpisodeT, times: number[]): SubtitleMeasure[] {
  if (ep.subtitles.style !== 'expert') return [];
  const starts = sceneStarts(ep);
  const out: SubtitleMeasure[] = [];
  for (const t of times) {
    let si = -1;
    starts.forEach((s, i) => { if (t >= s - 1e-6) si = i; });
    const scene = ep.scenes[si];
    if (!scene) continue;
    const rel = t - starts[si]!;
    for (const l of scene.lines) {
      if (rel < l.t || rel >= l.t + l.d) continue;
      const ps = linePhrases(l);
      let k = 0;
      ps.forEach((p, i) => { if (rel >= l.t + p.at) k = i; });
      const p = ps[k];
      if (!p) continue;
      const from = l.t + p.at;
      const to = k + 1 < ps.length ? l.t + ps[k + 1]!.at : l.t + l.d;
      const speaker = l.actor !== (ep.narrator ?? 'gennady');
      const { pos } = expertPlacement(ep, scene, p.text, from, to, speaker);
      const ink = subtitleInk(p.text, pos, speaker);
      const bad = zoneViolations(ink);
      out.push({
        t, sceneId: scene.id, text: p.text, pos, ink,
        margin: { top: ink.y - SAFE_BOX.y, bottom: SAFE_BOX.y + SAFE_BOX.h - (ink.y + ink.h), left: ink.x - SAFE_BOX.x, right: SAFE_BOX.x + SAFE_BOX.w - (ink.x + ink.w) },
        inside: bad.length === 0,
      });
    }
  }
  return out;
}

/** Блок для промпта GPT: точные границы безопасных зон и измеренные границы субтитров на присланных кадрах. */
export function geometryBrief(ms: SubtitleMeasure[]): string {
  const lines = ms.map((m) => `  t=${m.t.toFixed(1)} с, сцена ${m.sceneId}: субтитр «${m.text.slice(0, 40)}» (${m.pos}) занимает x ${Math.round(m.ink.x)}–${Math.round(m.ink.x + m.ink.w)}, y ${Math.round(m.ink.y)}–${Math.round(m.ink.y + m.ink.h)}; запас до границы зоны: сверху ${Math.round(m.margin.top)}, снизу ${Math.round(m.margin.bottom)}, слева ${Math.round(m.margin.left)}, справа ${Math.round(m.margin.right)} px — ${m.inside ? 'внутри' : 'ВНЕ зоны'}`);
  return [safeZoneBrief(), ...(lines.length ? ['Инструментальные измерения субтитров (шрифт, обводка, строки учтены; считано кодом отрисовки):', ...lines] : [])].join('\n');
}

/**
 * Сверка замечаний GPT про субтитры/безопасные зоны с измерением. Замечание не отбрасывается:
 * подтверждённое остаётся как есть; опровергнутое — понижается до minor с пометкой; без измерений — остаётся, помечено «не измерено».
 */
export function classifyVisionIssues(issues: QcIssue[], ms: SubtitleMeasure[]): QcIssue[] {
  return issues.map((i) => {
    const about = SUBTITLE_WORDS.test(i.problem) && (i.check.includes('safe_zone') || /безопас|зон|нижн|верхн|обрез/i.test(i.problem));
    if (!about) return i;
    const near = ms.filter((m) => i.at === undefined || Math.abs(m.t - i.at) <= 1.5);
    if (!near.length) return { ...i, confirmation: 'unmeasured' as const, problem: `${i.problem} [не измерено: на этом кадре субтитра нет в расчёте]` };
    const worst = near.find((m) => !m.inside);
    if (worst) return { ...i, confirmation: 'confirmed' as const, method: 'instrumental' as const, problem: `${i.problem} [подтверждено измерением: «${worst.text.slice(0, 30)}» вне зоны]` };
    const min = Math.min(...near.map((m) => Math.min(m.margin.top, m.margin.bottom, m.margin.left, m.margin.right)));
    return { ...i, confirmation: 'refuted' as const, severity: 'minor' as const, problem: `${i.problem} [не подтверждено измерением: запас до границы безопасной зоны ≥ ${Math.round(min)} px]` };
  });
}
