import type { ImportReport } from './types.js';

/** Отчёт об импорте для Telegram: сколько принято, какие сценарии отклонены (с точной причиной), дубли. */
export function formatImportReport(r: ImportReport, readyInQueue?: number): string {
  if (r.fatal) return `⛔ Файл не принят: ${r.fatal}`;
  const out: string[] = [];
  out.push(`📥 Импорт: в файле сценариев — ${r.total}`);
  out.push(`✅ Принято: ${r.accepted.length}`);
  if (r.duplicates.length) out.push(`♻️ Повторы (не добавлены): ${r.duplicates.length}`);
  if (r.rejected.length) out.push(`⚠️ Отклонено: ${r.rejected.length}`);
  for (const a of r.accepted.slice(0, 12)) {
    const note = [a.repairs ? `авто-правок: ${a.repairs}` : '', a.warnings ? `замечаний: ${a.warnings}` : ''].filter(Boolean).join(', ');
    out.push(`  • ${a.title}${a.format === 'text' ? ' (текст)' : ''}${note ? ` — ${note}` : ''}`);
  }
  if (r.accepted.length > 12) out.push(`  … и ещё ${r.accepted.length - 12}`);
  for (const d of r.duplicates.slice(0, 8)) out.push(`  ♻️ №${d.index + 1}${d.title ? ` «${d.title}»` : ''}: ${d.reason}`);
  for (const x of r.rejected.slice(0, 10)) {
    out.push(`  ❌ №${x.index + 1}${x.title ? ` «${x.title}»` : ''}:`);
    for (const re of x.reasons.slice(0, 3)) out.push(`     — ${re.message}${re.where ? ` (${re.where})` : ''}${re.hint ? `. ${re.hint}` : ''}`);
  }
  if (r.rejected.length > 10) out.push(`  … и ещё ${r.rejected.length - 10} с ошибками (полный список — в Mini App)`);
  if (readyInQueue !== undefined) out.push(`В очереди готовых к производству: ${readyInQueue}.`);
  return out.join('\n');
}
