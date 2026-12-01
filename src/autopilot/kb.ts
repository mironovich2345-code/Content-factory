import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { emptyStrategy, type KbFile } from './types.js';

/**
 * Постоянная база знаний редакции (CF-05). Отдельный файл на Volume (kb/knowledge.json), запись атомарная
 * (временный файл + rename), изменения — через update() под внутрипроцессным мьютексом. Хранит темы с источниками,
 * срезы анализа конкурентов, стратегию с историей изменений и историю собственных публикаций с характеристиками.
 */
export class KnowledgeBase {
  private cache?: KbFile;
  private chain: Promise<unknown> = Promise.resolve();
  readonly file: string;

  constructor(
    dir: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.file = path.join(dir, 'kb', 'knowledge.json');
  }

  private load(): KbFile {
    if (this.cache) return this.cache;
    if (existsSync(this.file)) {
      try {
        const raw = JSON.parse(readFileSync(this.file, 'utf8')) as KbFile;
        if (raw.schema === 1) return (this.cache = raw);
      } catch {
        // повреждённый файл не затираем молча: сохраняем копию и начинаем с чистой базы
        renameSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      }
    }
    return (this.cache = { schema: 1, seq: 0, topics: {}, snapshots: {}, strategy: emptyStrategy(this.now().toISOString()), strategyHistory: [], videos: {}, recommendations: [] });
  }

  /** Копия текущего состояния (читать можно без блокировки). */
  read(): KbFile {
    return structuredClone(this.load());
  }

  async update<T>(fn: (kb: KbFile) => T): Promise<T> {
    const run = this.chain.then(() => {
      const kb = structuredClone(this.load());
      const out = fn(kb);
      mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(kb, null, 2));
      renameSync(tmp, this.file);
      this.cache = kb;
      return out;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  nextId(kb: KbFile, prefix: string): string {
    kb.seq += 1;
    return `${prefix}${kb.seq}`;
  }
}
