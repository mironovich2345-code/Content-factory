import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

/**
 * Безопасное чтение и точечное обновление .env.
 *  - комментарии и порядок строк сохраняются;
 *  - меняются только явно переданные ключи;
 *  - запись атомарная, права 0600 (POSIX).
 */

const LINE_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)?\s*$/;

function unquote(raw: string): string {
  const v = raw.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"');
  }
  const hash = v.search(/\s#/);
  return (hash >= 0 ? v.slice(0, hash) : v).trim();
}

export function parseEnvText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const m = LINE_RE.exec(line);
    if (m) out[m[1]!] = unquote(m[2] ?? '');
  }
  return out;
}

export function readEnvFile(file: string): Record<string, string> {
  return existsSync(file) ? parseEnvText(readFileSync(file, 'utf8')) : {};
}

export function formatEnvValue(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error('значение не может содержать перевод строки');
  return /[\s#"'\\]/.test(value) ? `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : value;
}

/** Возвращает новый текст .env с обновлёнными ключами (остальное без изменений). */
export function updateEnvText(text: string, updates: Record<string, string>): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.length ? text.split(/\r?\n/) : [];
  const done = new Set<string>();
  const next = lines.map((line) => {
    if (/^\s*#/.test(line)) return line;
    const m = LINE_RE.exec(line);
    if (!m || !(m[1]! in updates) || done.has(m[1]!)) return line;
    done.add(m[1]!);
    return `${m[1]}=${formatEnvValue(updates[m[1]!]!)}`;
  });
  const missing = Object.keys(updates).filter((k) => !done.has(k));
  if (missing.length) {
    while (next.length && next[next.length - 1] === '') next.pop();
    next.push(...missing.map((k) => `${k}=${formatEnvValue(updates[k]!)}`), '');
  }
  return next.join(eol);
}

export function writeEnvUpdates(file: string, updates: Record<string, string>): void {
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, updateEnvText(current, updates), { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    /* Windows */
  }
}
