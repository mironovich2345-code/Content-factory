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

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { ExecExchange } from '../src/gptnative/exchange.js';
import { parseEnv } from '../src/config/env.js';

describe('CF-09.7.4 токен по SHA-256 без передачи открытого токена', () => {
  const tmp = () => mkdtempSync(join(tmpdir(), 'cf09t-'));
  it('gen-token.sh: токен только в файле 0600, в stdout только SHA-256, повтор без --rotate не меняет', () => {
    const d = tmp(); const f = join(d, 'env'); writeFileSync(f, 'CF09_EXEC_IMAGE=cf-exec\nCF09_EXEC_TOKEN=\n', { mode: 0o600 });
    const run1 = () => execFileSync('bash', ['deploy/cf09-agent/gen-token.sh', 'https://x.example.com'], { env: { PATH: process.env.PATH!, CF09_ENV_FILE: f, CF09_OWNER: process.env.USER ?? 'root' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const out = run1();
    const body = readFileSync(f, 'utf8');
    const token = /^CF09_EXEC_TOKEN=(.+)$/m.exec(body)![1]!;
    expect(out).toMatch(/^[0-9a-f]{64}$/); expect(out).toBe(createHash('sha256').update(token).digest('hex'));
    expect(out).not.toContain(token); expect(token).toMatch(/^cf9\.[0-9a-f]{8}\.[A-Za-z0-9_-]{40,}$/);
    expect(statSync(f).mode & 0o777).toBe(0o600); expect(body).toContain('CF09_EXEC_IMAGE=cf-exec'); expect(body).toContain('CF09_EXEC_URL=https://x.example.com');
    expect(run1()).toBe(out);
    rmSync(d, { recursive: true, force: true });
  });
  it('ExecExchange: токен с нужным хешем принят, неверный, пустой и чужой отклонены, без хеша обмен выключен', () => {
    const token = 'cf9.aaaaaaaa.' + 'x'.repeat(43); const h = createHash('sha256').update(token).digest('hex');
    const x = new ExecExchange(tmp(), undefined, Date.now, 1e6, h);
    expect(x.enabled).toBe(true);
    expect(x.authorize(`Bearer ${token}`)).toBe(true);
    expect(x.authorize(`Bearer ${token}x`)).toBe(false);
    expect(x.authorize('Bearer ')).toBe(false); expect(x.authorize(undefined)).toBe(false); expect(x.authorize(token)).toBe(false);
    const none = new ExecExchange(tmp()); expect(none.enabled).toBe(false); expect(none.authorize(`Bearer ${token}`)).toBe(false);
    const bad = new ExecExchange(tmp(), undefined, Date.now, 1e6, 'zz'); expect(bad.enabled).toBe(false); expect(bad.authorize(`Bearer ${token}`)).toBe(false);
  });
  it('env: формат хеша проверяется, обмен по умолчанию выключен, существующие токены работают', () => {
    expect(() => parseEnv({ CF09_EXEC_TOKEN_SHA256: 'abc' })).toThrow(/SHA-256/);
    expect(parseEnv({ CF09_EXEC_TOKEN_SHA256: 'A'.repeat(64) }).CF09_EXEC_TOKEN_SHA256).toBe('a'.repeat(64));
    const e = parseEnv({}); expect(e.CF09_EXEC_TOKEN_SHA256).toBeUndefined(); expect(e.CF09_EXEC_ENABLED).toBe(false);
    const d = tmp(); const a = new ExecExchange(d); const t = a.issueToken('t');
    const b = new ExecExchange(d, undefined, Date.now, 1e6, 'f'.repeat(64));
    expect(b.authorize(`Bearer ${t.token}`)).toBe(true);
  });
});
