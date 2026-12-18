import { redact } from './redact.js';

type Level = 'debug' | 'info' | 'warn' | 'error';

const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function threshold(): number {
  const lvl = (process.env.CF_LOG_LEVEL ?? 'info') as Level;
  return order[lvl] ?? order.info;
}

function emit(level: Level, msg: string, meta?: unknown): void {
  if (order[level] < threshold()) return;
  const line = meta === undefined ? msg : `${msg} ${safeJson(meta)}`;
  const text = redact(line);
  if (level === 'error' || level === 'warn') console.error(text);
  else console.log(text);
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

/** Логгер, который всегда пропускает вывод через маскирование секретов. */
export const log = {
  debug: (m: string, meta?: unknown) => emit('debug', m, meta),
  info: (m: string, meta?: unknown) => emit('info', m, meta),
  warn: (m: string, meta?: unknown) => emit('warn', m, meta),
  error: (m: string, meta?: unknown) => emit('error', m, meta),
};
