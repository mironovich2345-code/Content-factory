import { esc } from '../bot/telegram.js';
import { rubs } from '../bot/ui.js';
import { fmtTc } from './qc.js';
import { type FixArea, type QcReport, SCORE_LABEL, SCORE_MAX, type Verdict } from './types.js';

/** Краткая сводка проверки, хранится в карточке видео (полный отчёт — файлом на Volume). */
export interface QcSummary {
  verdict: Verdict;
  score?: number;
  critical: number;
  major: number;
  minor: number;
  costRub: number;
  /** Стоимость по частям: анализ кадров и распознавание речи (показываются раздельно). */
  visionRub: number;
  asrRub: number;
  /** Обязательные проверки без результата (не считаются пройденными). */
  notRun: string[];
  reportFile: string;
  error?: string;
  /** CF-07.2: почему ИИ-проверка остановлена (лимит токенов и расход) — для повторной проверки с увеличенным лимитом. */
  stop?: { reason: string; limit: number; outputTokens?: number; retried?: boolean; text: string };
}

export function summarize(r: QcReport, reportFile: string): QcSummary {
  const n = (s: string) => r.issues.filter((i) => i.severity === s).length;
  const cost = (id: string) => r.checks.filter((c) => c.id === id).reduce((a, c) => a + (c.costRub ?? 0), 0);
  return {
    verdict: r.verdict,
    ...(r.score !== undefined ? { score: r.score } : {}),
    critical: n('critical'),
    major: n('major'),
    minor: n('minor'),
    costRub: r.costRub,
    visionRub: Math.round(cost('vision') * 100) / 100,
    asrRub: Math.round(cost('transcript') * 100) / 100,
    notRun: r.checks.filter((c) => c.mandatory && (c.status === 'not_run' || c.status === 'skipped')).map((c) => c.title),
    reportFile,
    ...stopOf(r),
  };
}

function stopOf(r: QcReport): { stop?: NonNullable<QcSummary['stop']> } {
  const c = r.checks.find((x) => x.id === 'vision' && x.stop);
  return c?.stop ? { stop: { ...c.stop, text: c.reason ?? '' } } : {};
}

const plural = (k: number, one: string, few: string, many: string) => {
  const m10 = k % 10;
  const m100 = k % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};

/**
 * Подпись к видео (≤ 250 знаков): результат, качество, расходы. Подробный отчёт — по кнопке «Подробнее».
 *  ✅ Мультфильм готов. / Качество: 92/100 · Расходы: 1,80 ₽
 *  ⚠️ Требуется доработка. / Найдены 2 проблемы
 */
export function qcCaption(q: QcSummary | undefined, totalRub: number, title: string): string {
  const cost = `Расходы: ${rubs(totalRub)}`;
  if (!q) return `🎬 Мультфильм готов: ${title}\n${cost}`;
  if (q.error) return `🎬 Мультфильм готов: ${title}\nАвтопроверка не выполнена · ${cost}`;
  const problems = q.critical + q.major;
  if (q.verdict === 'accept') return `✅ Мультфильм готов: ${title}\nКачество: ${q.score}/100 · ${cost}`;
  if (q.verdict === 'incomplete') return `🎬 Мультфильм готов: ${title}\nТехника в порядке, ИИ-оценка не выполнена · ${cost}`;
  const head = q.verdict === 'reject' ? '⛔ Не рекомендуется к публикации' : '⚠️ Требуется доработка';
  const found = problems ? `${plural(problems, 'Найдена', 'Найдены', 'Найдено')} ${problems} ${plural(problems, 'проблема', 'проблемы', 'проблем')}` : `Качество: ${q.score}/100`;
  return `${head}: ${title}\n${found}${q.score !== undefined && problems ? ` · ${q.score}/100` : ''} · ${cost}`;
}

const VERDICT: Record<Verdict, string> = {
  accept: '✅ принять (85–100, без серьёзных проблем)',
  rework: '⚠️ доработать',
  reject: '⛔ отклонить (ниже 70)',
  blocked: '⛔ заблокировано критическим дефектом',
  incomplete: '◽ проверка не завершена — обязательные проверки без результата',
};
const AREA: Record<FixArea, string> = { script: 'Сценарий', visual: 'Визуал', voice: 'Озвучка', edit: 'Монтаж и техника' };
const SEV = { critical: '⛔', major: '⚠️', minor: '·' } as const;
const STATUS = { passed: '✅', failed: '❌', not_run: '◽', skipped: '⏭' } as const;

/** Подробный отчёт для кнопки «Подробнее» (HTML Telegram; длинный текст бот делит на части). */
export function qcDetails(r: QcReport): string {
  const out: string[] = [`<b>Автопроверка качества</b> (критерии ${r.version}): ${VERDICT[r.verdict]}`];
  if (r.scores) out.push(`Оценка ${r.score}/100: ${(Object.keys(SCORE_MAX) as (keyof typeof SCORE_MAX)[]).map((k) => `${SCORE_LABEL[k]} ${r.scores![k]}/${SCORE_MAX[k]}`).join(', ')}`);
  else out.push('Оценка по 100-балльной шкале не выставлена: ИИ-редактор не запускался.');
  out.push('', '<b>Проверки</b>');
  for (const c of r.checks) out.push(`${STATUS[c.status]} ${esc(c.title)}${c.reason ? ` — ${esc(c.reason)}` : ''}${c.costRub ? ` (${rubs(c.costRub)})` : ''}`);
  const areas = (Object.keys(AREA) as FixArea[]).filter((a) => r.rework[a].length);
  if (areas.length) {
    out.push('', '<b>Что исправить</b>');
    for (const a of areas) {
      out.push(`<i>${AREA[a]}</i>`);
      for (const i of r.issues.filter((x) => x.area === a).slice(0, 8)) out.push(`${SEV[i.severity]} ${i.at !== undefined ? `${fmtTc(i.at)} ` : ''}${esc(i.problem)} → ${esc(i.fix)}`);
    }
  } else out.push('', 'Замечаний нет.');
  const vision = r.checks.find((c) => c.id === 'vision')?.costRub ?? 0;
  const asr = r.checks.find((c) => c.id === 'transcript')?.costRub ?? 0;
  out.push('', `Расходы на проверку: ${rubs(r.costRub)} (кадры ${rubs(vision)}, распознавание ${rubs(asr)})`);
  for (const n of r.notes) out.push(`<i>${esc(n)}</i>`);
  out.push('<i>Оценка — редакторская; это не прогноз просмотров и удержания. Финальное решение — за вами.</i>');
  return out.join('\n');
}
