import { spawnSync } from 'node:child_process';
import { openSync, closeSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Linux flock attaches to the inherited open file description. Closing the
// parent's last descriptor (including on process death) releases the lock.
function lock(path: string, mode: '-s' | '-x' | '-xn') {
  const fd = openSync(path, 'r');
  const result = spawnSync('flock', [mode, '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] });
  if (result.status === 0) return fd;
  closeSync(fd);
  if (mode === '-xn' && result.status === 1) return undefined;
  throw result.error ?? Error('Cannot lock text cache');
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
  leases.set(dir, [...(leases.get(dir) ?? []), { fd, cache, budget }]);
  return dir;
}
export function releaseBundle(dir: string) {
  const readers = leases.get(dir);
  const lease = readers?.pop();
  if (!lease) return;
  closeSync(lease.fd);
  metadata(lease.cache, () => prune(lease.cache, lease.budget));
  if (!readers?.length) leases.delete(dir);
}

// Called under the metadata lock. Only generations published with this
// protocol have a size record. A builder or legacy reader cannot be evicted.
export function recordSize(generation: string, files: string[]) {
  const bytes = files.reduce((n, file) => n + statSync(file).size, 0);
  writeFileSync(join(generation, 'size'), String(bytes));
}
export function prune(cache: string, budget: number) {
  const entries = readdirSync(cache, { withFileTypes: true });
  const generations = entries
    .flatMap((entry) => {
      if (!entry.isDirectory() || !/^build-[a-zA-Z0-9]{6}$/.test(entry.name)) return [];
      const path = join(cache, entry.name);
      const size = join(path, 'size');
      const stat = statSync(size, { throwIfNoEntry: false });
      if (!stat) return [];
      return [{ path, bytes: Number(readFileSync(size, 'utf8')), time: stat.mtimeMs, name: entry.name }];
    })
    .sort((a, b) => a.time - b.time);
  let total = generations.reduce((n, g) => n + g.bytes, 0);
  const removed = new Set<string>();
  for (const g of generations) {
    if (total <= budget) break;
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
