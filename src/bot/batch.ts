import { videoReviewBlock } from '../qc/gate.js';
import { esc } from './telegram.js';
import type { BotState, ProductionBatch } from './types.js';
import { fmtMin, rubs, short } from './ui.js';

/**
 * Живой прогресс производства (CF-03.3.4): ОДНО сообщение на запуск — пакет из 4 роликов или один ролик.
 * Воркер правит его по мере работы: этап текущего ролика, сколько готово, сколько потрачено. По завершении то же
 * сообщение показывает итог (время и себестоимость) — отдельные «готово» и «итог пакета» не присылаются.
 * Текст всегда короче 250 символов: названия сокращаются, технические этапы не перечисляются.
 */

export interface LiveStage {
  jobId: string;
  /** Короткая подпись этапа: «озвучка 3/9», «кадры 45 %», «звук». */
  stage: string;
}

const MARK: Record<string, string> = { done: '✅', failed: '⚠️', cancelled: '⚪', running: '⏳', queued: '▫️', needs_attention: '⚠️' };

export function batchText(st: BotState, b: ProductionBatch, live?: LiveStage): string {
  const jobs = b.jobIds.map((id) => st.jobs[id]).filter((j): j is NonNullable<typeof j> => !!j);
  const blocked = jobs.filter((j) => j.status === 'done' && videoReviewBlock(st.projects[j.projectId]?.video)).length;
  const done = jobs.filter((j) => j.status === 'done').length - blocked;
  const failed = jobs.filter((j) => j.status === 'failed' || j.status === 'needs_attention').length;
  const spent = jobs.reduce((a, j) => a + (st.projects[j.projectId]?.video?.audio?.costRub ?? j.spentRub ?? 0), 0);
  const finished = jobs.every((j) => j.status !== 'queued' && j.status !== 'running');
  const titleOf = (pid: string, n: number) => esc(short(st.projects[pid]?.title ?? pid, n));
  const elapsed = fmtMin(Date.now() - Date.parse(b.startedAt));
  if (jobs.length === 1) {
    const j = jobs[0]!;
    const t = `«${titleOf(j.projectId, 40)}»`;
    if (blocked) return `⚠️ ${t}: рендер завершён, приёмка заблокирована.`;
    if (j.status === 'done') return `✅ ${t} готов за ${elapsed} · ${rubs(spent)}. Видео ниже.`;
    if (failed) return `⚠️ ${t} не собран — причина ниже.`;
    const stage = live?.jobId === j.id ? live.stage : j.status === 'queued' ? 'в очереди' : 'подготовка';
    return `⏳ ${t}: ${stage} · ${elapsed}${spent ? ` · ${rubs(spent)}` : ''}`;
  }
  if (finished) {
    return [`${failed || blocked ? '⚠️' : '✅'} Готово ${done} из ${jobs.length} за ${elapsed} · ${rubs(spent)}.`, blocked ? `Заблокировано проверкой: ${blocked}. Не собрано: ${failed}.` : failed ? `Не собрано: ${failed} — причина ниже.` : 'Видео ниже.'].join('\n');
  }
  const lines = jobs.map((j) => {
    const stage = live?.jobId === j.id ? ` — ${live.stage}` : '';
    return `${MARK[j.status] ?? '▫️'} ${titleOf(j.projectId, 26)}${stage}`;
  });
  return [`⏳ Производство ${done} из ${jobs.length} · ${rubs(spent)} из ≈ ${rubs(b.approvedRub)}`, ...lines].join('\n');
}
