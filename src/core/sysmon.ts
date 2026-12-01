import { existsSync, readdirSync, readFileSync } from 'node:fs';

/**
 * Замеры памяти для диагностики рендера (Linux /proc и cgroup). На других ОС возвращает undefined.
 *
 * Два разных показателя:
 *  - RSS группы процессов рендера (Node-дочерний процесс + Chromium + кодировщик) — «живая» память;
 *  - память контейнера по cgroup — то, что видит Railway. Она включает файловый кеш (page cache), который ядро
 *    освобождает при нехватке, поэтому «2 ГБ из 2 ГБ» в панели само по себе не доказывает нехватку памяти.
 */

const PAGE = 4096;

function readNum(file: string): number | undefined {
  try {
    const v = readFileSync(file, 'utf8').trim();
    if (v === 'max') return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  } catch {
    return undefined;
  }
}

/** RSS (байты) всех процессов, чей pgid равен pgid (группа detached-дочернего процесса). */
export function processGroupRss(pgid: number): { bytes: number; pids: number[]; names: string[] } | undefined {
  if (!existsSync('/proc/self/stat')) return undefined;
  let bytes = 0;
  const pids: number[] = [];
  const names: string[] = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      // поле comm в скобках может содержать пробелы — разбираем после последней «)»
      const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const pgrp = Number(rest[2]);
      if (pgrp !== pgid || rest[0] === 'Z') continue;
      const rssPages = Number(readFileSync(`/proc/${name}/statm`, 'utf8').split(' ')[1]);
      bytes += rssPages * PAGE;
      pids.push(Number(name));
      names.push(stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')')));
    } catch {
      /* процесс завершился во время обхода */
    }
  }
  return { bytes, pids, names };
}

export interface CgroupMemory {
  /** Полное потребление по cgroup (включая файловый кеш). */
  usage: number;
  /** Без неактивного файлового кеша — как считает `docker stats`. */
  workingSet: number;
  limit?: number;
  /** Пик с начала жизни cgroup (если ядро его ведёт). */
  peak?: number;
}

export function cgroupMemory(): CgroupMemory | undefined {
  // cgroup v2
  const v2 = readNum('/sys/fs/cgroup/memory.current');
  if (v2 !== undefined) {
    const stat = statFile('/sys/fs/cgroup/memory.stat');
    return { usage: v2, workingSet: Math.max(0, v2 - (stat.inactive_file ?? 0)), limit: readNum('/sys/fs/cgroup/memory.max'), peak: readNum('/sys/fs/cgroup/memory.peak') };
  }
  // cgroup v1
  const v1 = readNum('/sys/fs/cgroup/memory/memory.usage_in_bytes');
  if (v1 !== undefined) {
    const stat = statFile('/sys/fs/cgroup/memory/memory.stat');
    const limit = readNum('/sys/fs/cgroup/memory/memory.limit_in_bytes');
    return {
      usage: v1,
      workingSet: Math.max(0, v1 - (stat.total_inactive_file ?? stat.inactive_file ?? 0)),
      limit: limit && limit < 2 ** 60 ? limit : undefined,
      peak: readNum('/sys/fs/cgroup/memory/memory.max_usage_in_bytes'),
    };
  }
  return undefined;
}

function statFile(file: string): Record<string, number> {
  const out: Record<string, number> = {};
  try {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const [k, v] = line.split(' ');
      if (k && v) out[k] = Number(v);
    }
  } catch {
    /* нет файла */
  }
  return out;
}

/** Счётчик OOM-убийств в cgroup (v2: memory.events oom_kill; v1: memory.oom_control oom_kill). */
export function cgroupOomKills(): number | undefined {
  const v2 = statFile('/sys/fs/cgroup/memory.events');
  if (v2.oom_kill !== undefined) return v2.oom_kill;
  const v1 = statFile('/sys/fs/cgroup/memory/memory.oom_control');
  return v1.oom_kill;
}

export const mb = (bytes: number | undefined): string => (bytes === undefined ? '—' : `${Math.round(bytes / 1048576)} МБ`);
