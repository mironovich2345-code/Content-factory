/**
 * Время редакции в заданном часовом поясе (по умолчанию Europe/Moscow) без внешних библиотек.
 */

export interface ZonedParts {
  date: string; // YYYY-MM-DD
  hhmm: string; // HH:MM
  weekday: number; // 1 — понедельник … 7 — воскресенье
}

export function zoned(now: Date, tz: string): ZonedParts {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  const wd = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday!) + 1;
  return { date: `${p.year}-${p.month}-${p.day}`, hhmm: `${p.hour}:${p.minute}`, weekday: wd };
}

/** ISO-неделя вида 2026-W49 для даты YYYY-MM-DD. */
export function isoWeek(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d.getTime() - firstThursday.getTime()) / 86_400_000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export function validHhmm(v: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
}

/** Наступило ли время hhmm сегодня (сравнение строк ЧЧ:ММ). */
export function isDue(now: ZonedParts, hhmm: string): boolean {
  return validHhmm(hhmm) && now.hhmm >= hhmm;
}
