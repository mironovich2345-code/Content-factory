import { existsSync, readdirSync, rmSync, statfsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Контроль заполнения Volume и политика хранения (CF-03.2).
 * Удаляются только временные файлы: рабочие каталоги сегментов, кадры сверки, временные каталоги рендера.
 * Готовые видео не удаляются: политика их хранения (утверждённые — навсегда, неутверждённые — N дней)
 * включается отдельным решением владельца.
 */

export function volumeUsage(dir: string): { usedPercent: number; freeMb: number; totalMb: number } | undefined {
  try {
    const s = statfsSync(dir);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    return { usedPercent: total ? Math.round(((total - free) / total) * 100) : 0, freeMb: Math.round(free / 1048576), totalMb: Math.round(total / 1048576) };
  } catch {
    return undefined;
  }
}

export function cleanupTemp(dataDir: string, now = Date.now(), maxAgeMs = 2 * 86_400_000): { removed: string[] } {
  const removed: string[] = [];
  const sweep = (root: string, filter: (name: string) => boolean = () => true) => {
    if (!existsSync(root)) return;
    for (const name of readdirSync(root)) {
      if (!filter(name)) continue;
      const p = path.join(root, name);
      try {
        if (now - statSync(p).mtimeMs > maxAgeMs) {
          rmSync(p, { recursive: true, force: true });
          removed.push(p);
        }
      } catch {
        /* уже удалён */
      }
    }
  };
  sweep(path.join(dataDir, 'bot', 'work'));
  sweep(path.join(dataDir, 'bot', 'compare'));
  sweep(os.tmpdir(), (n) => n.startsWith('cf-render-'));
  return { removed };
}
