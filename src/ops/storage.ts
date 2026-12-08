import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * CF-06.8: аудит диска и политика хранения. Модуль ТОЛЬКО ЧИТАЕТ: ничего не удаляет и не архивирует сам.
 * Удаление существующих материалов — только по отдельному согласованию владельца; здесь строится отчёт, оценка
 * «на сколько дней хватит места» и список кандидатов на архивацию, которые владелец утверждает вручную.
 */

export interface StorageCategory {
  id: string;
  label: string;
  bytes: number;
  files: number;
  /** Можно ли освободить без потери результата (временное/пересоздаваемое) — решение по удалению всё равно за владельцем. */
  reclaim: 'temp' | 'rebuildable' | 'keep';
}

export interface StorageReport {
  at: string;
  totalMb: number;
  freeMb: number;
  usedPercent: number;
  categories: StorageCategory[];
  /** Средний размер готового ролика (MP4) по фактическим файлам; undefined — роликов ещё нет. */
  avgVideoMb?: number;
  /** На сколько роликов хватает места до порога остановки циклов. */
  videosUntilStop?: number;
  daysUntilStopAt4?: number;
  daysUntilStopAt10?: number;
  verdict: 'ok' | 'warn' | 'stop';
  policy: string[];
}

const LAYOUT: { id: string; label: string; rel: string; reclaim: StorageCategory['reclaim'] }[] = [
  { id: 'videos', label: 'Готовые видео (MP4)', rel: 'bot/videos', reclaim: 'keep' },
  { id: 'voiced', label: 'Кеш озвучки', rel: 'cache/voiced', reclaim: 'rebuildable' },
  { id: 'cache', label: 'Прочий кеш', rel: 'cache', reclaim: 'rebuildable' },
  { id: 'work', label: 'Рабочие файлы рендера', rel: 'bot/work', reclaim: 'temp' },
  { id: 'compare', label: 'Кадры сверки', rel: 'bot/compare', reclaim: 'temp' },
  { id: 'qc', label: 'Отчёты и кадры QC', rel: 'qc', reclaim: 'keep' },
  { id: 'kb', label: 'База знаний и резерв тем', rel: 'kb', reclaim: 'keep' },
  { id: 'ledger', label: 'Журнал расходов', rel: 'ledger', reclaim: 'keep' },
  { id: 'bot', label: 'Состояние бота и журнал событий', rel: 'bot', reclaim: 'keep' },
];

function walk(dir: string): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;
  if (!existsSync(dir)) return { bytes, files };
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    let names: string[];
    try {
      names = readdirSync(d);
    } catch {
      continue;
    }
    for (const n of names) {
      const p = path.join(d, n);
      try {
        const s = statSync(p);
        if (s.isDirectory()) stack.push(p);
        else {
          bytes += s.size;
          files++;
        }
      } catch {
        /* файл исчез во время обхода */
      }
    }
  }
  return { bytes, files };
}

export interface StorageInput {
  dataDir: string;
  usage?: { totalMb: number; freeMb: number; usedPercent: number };
  minFreeMb: number;
  /** Мегабайт на ролик, если фактических видео ещё нет (оценка из настроек, не измерение). */
  assumeVideoMb?: number;
  now?: Date;
}

export function storageReport(i: StorageInput): StorageReport {
  // вложенные каталоги не должны считаться дважды: вычитаем детей из родителей
  const raw = LAYOUT.map((c) => ({ ...c, ...walk(path.join(i.dataDir, c.rel)) }));
  const categories: StorageCategory[] = raw.map((c) => {
    let bytes = c.bytes;
    let files = c.files;
    for (const other of raw) {
      if (other !== c && other.rel.startsWith(c.rel + '/')) {
        bytes -= other.bytes;
        files -= other.files;
      }
    }
    return { id: c.id, label: c.label, bytes: Math.max(0, bytes), files: Math.max(0, files), reclaim: c.reclaim };
  });
  const vids = categories.find((c) => c.id === 'videos')!;
  const avgVideoMb = vids.files > 0 ? Math.round((vids.bytes / vids.files / 1048576) * 10) / 10 : undefined;
  const perVideo = avgVideoMb ?? i.assumeVideoMb;
  const usage = i.usage;
  const usable = usage ? Math.max(0, usage.freeMb - i.minFreeMb) : undefined;
  const videosUntilStop = usable !== undefined && perVideo ? Math.floor(usable / perVideo) : undefined;
  const days = (perDay: number) => (videosUntilStop !== undefined ? Math.floor(videosUntilStop / perDay) : undefined);
  const verdict: StorageReport['verdict'] = !usage ? 'warn' : usage.freeMb < i.minFreeMb ? 'stop' : (videosUntilStop ?? 99) < 40 || usage.usedPercent >= 80 ? 'warn' : 'ok';
  return {
    at: (i.now ?? new Date()).toISOString(),
    totalMb: usage?.totalMb ?? 0,
    freeMb: usage?.freeMb ?? 0,
    usedPercent: usage?.usedPercent ?? 0,
    categories,
    avgVideoMb,
    videosUntilStop,
    daysUntilStopAt4: days(4),
    daysUntilStopAt10: days(10),
    verdict,
    policy: [
      `Новые автономные циклы не запускаются, если свободно меньше ${i.minFreeMb} МБ (уже действует предпроверка).`,
      'Автоматически удаляются только временные файлы старше 2 суток (рабочие каталоги рендера, кадры сверки).',
      'Готовые видео, отчёты QC, журнал расходов и состояние бота сами не удаляются — только по отдельному согласованию владельца.',
      'Предлагаемая политика (включается отдельным решением): утверждённые и опубликованные ролики хранить вечно; отклонённые и заблокированные — выгружать и удалять через 14 дней; кеш озвучки старше 30 дней — пересоздаваемый.',
      'Бэкап: раз в сутки выгружать state.json и журнал расходов (до нескольких МБ) во внешнее хранилище владельца; видео — только утверждённые. Внешнее хранилище и ключи выбирает владелец.',
    ],
  };
}
