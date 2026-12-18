import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Детерминированный хеш запроса: одинаковые параметры → один ключ кеша. */
export function stableHash(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`;
}

/** Файловый кеш бинарных результатов (например, MP3) с JSON-метаданными. */
export class FileCache {
  constructor(readonly dir: string) {}

  paths(key: string, ext: string) {
    return {
      data: path.join(this.dir, `${key}.${ext}`),
      meta: path.join(this.dir, `${key}.json`),
    };
  }

  get(key: string, ext: string): { data: Buffer; meta: Record<string, unknown>; file: string } | undefined {
    const p = this.paths(key, ext);
    if (!existsSync(p.data) || !existsSync(p.meta)) return undefined;
    return { data: readFileSync(p.data), meta: JSON.parse(readFileSync(p.meta, 'utf8')), file: p.data };
  }

  set(key: string, ext: string, data: Buffer, meta: Record<string, unknown>): string {
    mkdirSync(this.dir, { recursive: true });
    const p = this.paths(key, ext);
    // атомарная запись: сначала во временный файл
    writeFileSync(p.data + '.tmp', data);
    renameSync(p.data + '.tmp', p.data);
    writeFileSync(p.meta, JSON.stringify(meta, null, 2));
    return p.data;
  }
}
