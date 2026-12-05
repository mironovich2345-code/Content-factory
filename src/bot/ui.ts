import { esc, type InlineKeyboard } from './telegram.js';

/**
 * Правила интерфейса бота (CF-03.3.4, UX-аудит).
 * Владелец не читает длинные сообщения: обычное уведомление — до 250 видимых символов, только результат, стоимость,
 * статус и действие. Технические подробности — за кнопкой «ℹ️ Подробнее», полный сценарий — за «📖 Сценарий».
 * Исключения: утренний пакет (4 темы с хуками) — до 600 символов; тексты, открытые кнопками «Подробнее» / «Сценарий».
 */
export const NOTICE_MAX = 250;

export const CTA_SHORT: Record<'subscribe' | 'comment' | 'save' | 'keyword', string> = { subscribe: 'подписка', comment: 'комментарий', save: 'сохранить', keyword: '«КАК»' };
export const DIGEST_MAX = 600;

/** Видимая длина HTML-сообщения Telegram (без тегов и с раскрытыми сущностями). */
export function visibleLength(html: string): number {
  return [...html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"')].length;
}

export const rubs = (v: number) => (Number.isFinite(v) ? `${v.toFixed(2).replace('.', ',')} ₽` : 'цена не рассчитана');

/** Короткое название для строки уведомления. */
export function short(title: string, n = 34): string {
  const t = title.trim();
  return [...t].length > n ? `${[...t].slice(0, n - 1).join('').trimEnd()}…` : t;
}

export const qt = (title: string, n = 34) => `«${esc(short(title, n))}»`;

export function fmtMin(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} с` : `${Math.floor(s / 60)} мин${s % 60 ? ` ${s % 60} с` : ''}`;
}

/**
 * Ошибка человеческим языком: что случилось и что делать. Технический текст — только в «Подробнее».
 * kind — из explainFailure; raw — исходное сообщение (для распознавания).
 */
export function humanError(kind: string, raw = ''): string {
  const r = raw.toLowerCase();
  if (kind === 'budget' || /согласованной суммы|лимит/.test(r)) return 'закончилась согласованная сумма. Уже оплаченное сохранено — повтор не оплачивает его снова.';
  if (/enospc|no space|места на диске/.test(r)) return 'на сервере закончилось место. Временные файлы нужно очистить.';
  if (kind === 'killed' || /oom|memory|памят/.test(r)) return 'серверу не хватило памяти. Повтор обычно проходит.';
  if (kind === 'frame-timeout' || kind === 'job-timeout' || /timeout|тайм-аут|timed out/.test(r)) return 'сборка видео не уложилась во время. Повтор обычно проходит.';
  if (kind === 'crash' || /chromium|target closed|protocol error|browser/.test(r)) return 'сбой программы, которая рисует кадры. Повтор обычно проходит.';
  if (kind === 'visual-layout') return 'ошибка композиции. Сцена, элемент и причина указаны в «Подробнее».';
  if (/speechkit|tts|озвучк|синтез/.test(r)) return 'сервис озвучки не ответил. Оплаченные реплики сохранены — повтор их не оплачивает.';
  if (/telegram|fetch failed|econnreset|socket/.test(r)) return 'не удалось связаться с Telegram. Видео сохранено.';
  if (kind === 'cancelled') return 'сервер перезапускался. Задача продолжится сама.';
  return 'техническая ошибка. Подробности — в «Подробнее».';
}

/** Ряд кнопок из пар, без пустых. */
export function rows(...r: (InlineKeyboard[number] | false | undefined)[]): InlineKeyboard {
  return r.filter((x): x is InlineKeyboard[number] => !!x && x.length > 0);
}
