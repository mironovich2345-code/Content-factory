import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, statSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareDirs, cleanupWork } from '../src/gptnative/agent.js';

describe('CF-09.7.1 права и очистка под Rootless Docker', () => {
  it('prepareDirs: пакет читаем всеми, каталог результата доступен на запись пользователю контейнера', () => {
    const d = mkdtempSync(join(tmpdir(), 'cf09t-'));
    const pkg = join(d, 'p.tgz'); const out = join(d, 'out');
    writeFileSync(pkg, 'x', { mode: 0o600 }); mkdirSync(out, { mode: 0o700 });
    prepareDirs(pkg, out);
    expect(statSync(pkg).mode & 0o777).toBe(0o644);
    expect(statSync(out).mode & 0o777).toBe(0o777);
    rmSync(d, { recursive: true, force: true });
  });
  it('cleanupWork: без остатка контейнер не запускается', async () => {
    const d = mkdtempSync(join(tmpdir(), 'cf09t-')); writeFileSync(join(d, 'a'), '1');
    const calls: string[][] = [];
    await cleanupWork(d, 'cf-exec', async (a) => { calls.push(a); });
    expect(existsSync(d)).toBe(false);
    expect(calls).toHaveLength(0);
  });
  it('cleanupWork: остаток чужого UID удаляется изолированным контейнером без сети', async () => {
    const d = mkdtempSync(join(tmpdir(), 'cf09t-')); writeFileSync(join(d, 'a'), '1');
    const calls: string[][] = [];
    // имитация: обычное удаление не сработало (файлы чужого UID)
    const fsMod = await import('node:fs');
    const orig = fsMod.rmSync;
    const exec = async (a: string[]) => { calls.push(a); };
    // каталог не удаляем заранее: подменить rmSync нельзя в ESM, поэтому проверяем через пустой path с остатком
    // — симулируем остаток, делая каталог недоступным для удаления через неразрешённую вложенность
    void orig;
    const { chmodSync } = fsMod;
    mkdirSync(join(d, 'sub'), { recursive: true }); writeFileSync(join(d, 'sub', 'f'), '1');
    if (process.getuid && process.getuid() === 0) { await cleanupWork(d, 'cf-exec', exec); return; } // root удалит сам
    chmodSync(join(d, 'sub'), 0o500);
    await cleanupWork(d, 'cf-exec', async (a) => { calls.push(a); chmodSync(join(d, 'sub'), 0o700); });
    const a = calls[0]!.join(' ');
    expect(a).toContain('--network none'); expect(a).toContain('--user 0:0');
    expect(a).toContain('--cap-drop ALL'); expect(a).toContain('no-new-privileges');
    expect(a).not.toMatch(/token|TOKEN|secret/);
    expect(existsSync(d)).toBe(false);
  });
});
