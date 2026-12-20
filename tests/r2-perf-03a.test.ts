import { afterEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { textBundle } from '../r2/qc/text-cache.js';
import { check } from '../r2/qc/report.js';

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'text-cache-'));
  roots.push(root);
  for (const dir of ['r2/mg', 'r2/qc', 'node_modules']) mkdirSync(join(root, dir), { recursive: true });
  const dep = join(root, 'node_modules/input.js');
  writeFileSync(dep, 'original');
  const build = vi.fn(async (_root: string, dir: string) => {
    mkdirSync(dir);
    writeFileSync(join(dir, 'bundle.js'), readFileSync(dep));
    return [dep];
  });
  return { root, dep, build, get: () => textBundle(root, build) };
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
it('reuses the bundle and invalidates sources, configuration, lock and installed inputs', async () => {
  const { root, dep, build, get } = fixture();
  let dir = await get();
  expect(await get()).toBe(dir);
  expect(build).toHaveBeenCalledTimes(1);
  for (const file of [
    'r2/mg/Layer.tsx',
    'r2/qc/text-frame.tsx',
    'package-lock.json',
    'tsconfig.json',
    'r2/qc/text-cache.ts',
  ]) {
    writeFileSync(join(root, file), 'a');
    const added = await get();
    expect(added).not.toBe(dir);
    writeFileSync(join(root, file), 'b');
    dir = await get();
    expect(dir).not.toBe(added);
  }
  vi.stubEnv('BROWSERSLIST_ENV', 'test-cache-key');
  const next = await get();
  expect(next).not.toBe(dir);
  writeFileSync(dep, 'modified');
  const rebuilt = await get();
  expect(rebuilt).not.toBe(next);
  expect(readFileSync(join(rebuilt, 'bundle.js'), 'utf8')).toBe('modified');
  expect(await get()).toBe(rebuilt);
});
it('rejects damage, propagates build errors and never publishes a partial bundle', async () => {
  const { get, build } = fixture();
  const dir = await get();
  writeFileSync(join(dir, 'bundle.js'), 'broken');
  build.mockRejectedValueOnce(new Error('compilation failed'));
  await expect(get()).rejects.toThrow('compilation failed');
  const next = await get();
  expect(next).not.toBe(dir);
  expect(await get()).toBe(next);
  expect(build).toHaveBeenCalledTimes(3);
});
it('concurrent cold builds keep both readers valid and publish only a complete result', async () => {
  const { get } = fixture();
  const dirs = await Promise.all([get(), get()]);
  expect(dirs).toContain(await get());
  for (const dir of dirs) expect(readFileSync(join(dir, 'bundle.js'), 'utf8')).toBe('original');
});
it('fails closed when Chromium cannot start', () => {
  const { root } = fixture();
  vi.stubEnv('R1_BROWSER', join(root, 'missing-browser'));
  const result = check({ scene: 'r2/examples/cafe.json', out: root });
  expect(result.status).toBe('FAIL');
  expect(result.textMeasured).toBe(false);
  expect(result.issues).toContainEqual(
    expect.objectContaining({ code: 'TEXT_CHECK_FAILED', severity: 'FAIL' }),
  );
}, 70000);
