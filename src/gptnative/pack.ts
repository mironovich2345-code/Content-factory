import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Создаёт tar.gz из каталога (только перечисленные записи). */
export async function packTgz(srcDir: string, out: string, entries: string[]): Promise<void> {
  await run('tar', ['-czf', out, '-C', srcDir, ...entries], { timeout: 120_000 });
}

/**
 * Безопасная распаковка недоверенного архива: только обычные файлы и каталоги, имена строго по шаблону,
 * без абсолютных путей, «..» и ссылок. Лишние записи — отказ целиком.
 */
export async function safeUnpack(tgz: string, dest: string, allowed: RegExp): Promise<void> {
  const list = (await run('tar', ['-tvzf', tgz], { timeout: 60_000, maxBuffer: 8_000_000 })).stdout.split('\n').filter(Boolean);
  if (list.length > 400) throw new Error('в архиве слишком много записей');
  for (const line of list) {
    const type = line[0];
    const entry = /\s\d{4}-\d\d-\d\d \d\d:\d\d\s(.+)$/.exec(line)?.[1];
    if (!entry) throw new Error('не удалось разобрать содержимое архива');
    if (type !== '-' && type !== 'd') throw new Error(`недопустимый тип записи в архиве: ${entry.slice(0, 80)}`);
    if (entry.startsWith('/') || entry.split('/').includes('..') || !allowed.test(entry.replace(/^\.\//, ''))) throw new Error(`недопустимое имя в архиве: ${entry.slice(0, 80)}`);
  }
  mkdirSync(dest, { recursive: true });
  await run('tar', ['-xzf', tgz, '-C', dest, '--no-same-owner', '--no-same-permissions'], { timeout: 120_000 });
}
