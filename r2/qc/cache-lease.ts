import { spawnSync } from 'node:child_process';
import {
  openSync,
  closeSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

// Linux flock attaches to the inherited open file description. Closing the
// parent's last descriptor (including on process death) releases the lock.
function lock(path: string, mode: '-s' | '-x' | '-xn') {
  const fd = openSync(path, 'r');
  let acquired = false;
  try {
    const result = spawnSync('flock', [mode, '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] });
    if (result.status === 0) {
      acquired = true;
      return fd;
    }
    if (mode === '-xn' && result.status === 1) return undefined;
    throw result.error ?? Error('Cannot lock text cache');
  } finally {
    if (!acquired) closeSync(fd);
  }
}

export function metadata<T>(cache: string, action: () => T) {
  const fd = lock(cache, '-x')!;
  try {
    return action();
  } finally {
    closeSync(fd);
  }
}

const leases = new Map<string, { fd: number; cache: string; budget: number }[]>();
export function retain(dir: string, cache: string, budget: number) {
  const fd = lock(dir, '-s')!;
  try {
    // Already under metadata: do not hand out a lease until cleanup succeeds.
    prune(cache, budget);
    leases.set(dir, [...(leases.get(dir) ?? []), { fd, cache, budget }]);
    return dir;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
export function releaseBundle(dir: string) {
  const readers = leases.get(dir);
  const lease = readers?.pop();
  if (!lease) return;
  closeSync(lease.fd);
  if (!readers?.length) leases.delete(dir);
  metadata(lease.cache, () => prune(lease.cache, lease.budget));
}

// Creation and identification are serialized with prune. Unlike a PID or
// timeout, this lock also protects a paused builder and dies with its process.
export function beginBuild(cache: string) {
  return metadata(cache, () => {
    const generation = mkdtempSync(join(cache, 'build-'));
    try {
      writeFileSync(join(generation, 'building'), '');
      const fd = lock(generation, '-x')!;
      return { generation, close: () => closeSync(fd) };
    } catch (error) {
      rmSync(generation, { recursive: true, force: true });
      throw error;
    }
  });
}
export function recordSize(generation: string, files: string[]) {
  const bytes = files.reduce((n, file) => n + statSync(file).size, 0);
  writeFileSync(join(generation, 'size'), String(bytes));
}
export function prune(cache: string, budget: number) {
  const entries = readdirSync(cache, { withFileTypes: true });
  const removed = new Set<string>();
  const generations = entries
    .flatMap((entry) => {
      if (!entry.isDirectory() || !/^build-[a-zA-Z0-9]{6}$/.test(entry.name)) return [];
      const path = join(cache, entry.name);
      if (statSync(join(path, 'building'), { throwIfNoEntry: false })) {
        const fd = lock(path, '-xn');
        if (fd !== undefined) {
          try {
            rmSync(path, { recursive: true, force: true });
            removed.add(entry.name);
          } finally {
            closeSync(fd);
          }
        }
        return [];
      }
      const size = join(path, 'size');
      const stat = statSync(size, { throwIfNoEntry: false });
      if (!stat) return []; // legacy generation without a builder marker
      if (!statSync(join(path, 'dist'), { throwIfNoEntry: false })?.isDirectory()) {
        rmSync(path, { recursive: true, force: true });
        removed.add(entry.name);
        return [];
      }
      // Malformed accounting must not turn the total into NaN. Evict only
      // under the same exclusive lock as a normal over-budget generation.
      const raw = stat.isFile() && stat.size <= 16 ? readFileSync(size, 'utf8') : '';
      const invalid = !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw));
      return [{ path, bytes: invalid ? 0 : Number(raw), invalid, time: stat.mtimeMs, name: entry.name }];
    })
    .sort((a, b) => a.time - b.time);
  let total = generations.reduce((n, g) => n + g.bytes, 0);
  for (const g of generations) {
    if (!g.invalid && total <= budget) continue;
    const fd = lock(join(g.path, 'dist'), '-xn');
    if (fd === undefined) continue;
    try {
      rmSync(g.path, { recursive: true, force: true });
      removed.add(g.name);
      total -= g.bytes;
    } finally {
      closeSync(fd);
    }
  }
  if (!removed.size) return;
  for (const entry of entries) {
    if (!entry.isFile() || !/^\w{64}\.json$/.test(entry.name)) continue;
    const pointer = join(cache, entry.name);
    try {
      if (removed.has(JSON.parse(readFileSync(pointer, 'utf8')).generation)) rmSync(pointer);
    } catch {
      /* Damaged pointers are replaced on the next cache miss. */
    }
  }
}
