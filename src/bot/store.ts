import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { EpisodeT } from '../video/engine/schema.js';
import { CfError } from '../core/errors.js';
import {
  type BotState,
  type Job,
  type JobKind,
  MAX_RESTART_RESUMES,
  type Project,
  type ProjectStatus,
  TRANSITIONS,
} from './types.js';

/**
 * Хранилище бота на Volume: state.json (атомарная запись через временный файл + rename) и
 * events.jsonl (журнал переходов). Все изменения проходят через `tx()` — внутрипроцессный мьютекс:
 * запись в файл происходит до того, как бот ответит пользователю или запустит задачу.
 * На Railway работает один процесс сервиса, поэтому межпроцессная блокировка не нужна;
 * CLI только читает состояние.
 */

const MAX_PROCESSED = 500;

export function episodeHash(ep: EpisodeT): string {
  return createHash('sha256').update(canonicalJson(ep)).digest('hex');
}

function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const keys = Object.keys(v as object).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

export const newToken = (): string => randomBytes(4).toString('hex');

export class TransitionError extends CfError {
  constructor(msg: string) {
    super(msg, 'BOT_TRANSITION');
  }
}

export function emptyState(): BotState {
  return { schema: 1, seq: 0, projects: {}, jobs: {}, offset: 0, processedUpdates: [], createKeys: {} };
}

export class BotStore {
  readonly dir: string;
  private state: BotState;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    dataDir: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.dir = path.join(dataDir, 'bot');
    mkdirSync(path.join(this.dir, 'videos'), { recursive: true });
    this.state = this.load();
  }

  get file(): string {
    return path.join(this.dir, 'state.json');
  }

  get videosDir(): string {
    return path.join(this.dir, 'videos');
  }

  private load(): BotState {
    if (!existsSync(this.file)) return emptyState();
    const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as BotState;
    if (parsed.schema !== 1) throw new CfError(`неизвестная версия state.json: ${String(parsed.schema)}`, 'BOT_STATE');
    return { ...emptyState(), ...parsed };
  }

  private persist(state: BotState): void {
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 1), 'utf8');
    renameSync(tmp, this.file);
  }

  /** Снимок состояния только для чтения (глубокая копия). */
  snapshot(): BotState {
    return structuredClone(this.state);
  }

  /**
   * Транзакция: изменения применяются к копии и сохраняются на диск атомарно.
   * Если fn бросает исключение — состояние не меняется.
   */
  tx<T>(fn: (s: BotState) => T): Promise<T> {
    const run = this.chain.then(() => {
      const draft = structuredClone(this.state);
      const out = fn(draft);
      this.persist(draft);
      this.state = draft;
      return out;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /**
   * Кнопка «ℹ️ Подробнее» (CF-03.3.4): технический текст сохраняется на Volume и показывается только по нажатию.
   * Хранятся последние 300 записей.
   */
  async detailsButton(text: string, label = 'ℹ️ Подробнее'): Promise<{ text: string; callback_data: string }> {
    const key = randomBytes(5).toString('hex');
    await this.tx((s) => {
      const d = (s.details ??= {});
      d[key] = { text, at: this.nowIso() };
      const keys = Object.keys(d);
      if (keys.length > 300) for (const k of keys.sort((x, y) => d[x]!.at.localeCompare(d[y]!.at)).slice(0, keys.length - 300)) delete d[k];
    });
    return { text: label, callback_data: `dt|${key}` };
  }

  event(type: string, data: Record<string, unknown>): void {
    appendFileSync(path.join(this.dir, 'events.jsonl'), JSON.stringify({ ts: this.now().toISOString(), type, ...data }) + '\n', 'utf8');
  }

  // ---------- операции над состоянием (вызываются внутри tx) ----------

  nowIso(): string {
    return this.now().toISOString();
  }

  createProject(s: BotState, init: { title: string; episode: EpisodeT; templateId?: string; source: 'template' | 'openai' | 'owner' }): Project {
    s.seq += 1;
    const id = `p${s.seq}`;
    const at = this.nowIso();
    const p: Project = {
      id,
      title: init.title,
      templateId: init.templateId,
      status: 'script_ready',
      versions: [{ v: 1, hash: episodeHash(init.episode), episode: init.episode, source: init.source, templateId: init.templateId, createdAt: at }],
      currentVersion: 1,
      feedback: [],
      history: [{ at, from: null, to: 'script_ready', note: init.templateId ? `шаблон ${init.templateId}` : undefined }],
      token: newToken(),
      createdAt: at,
      updatedAt: at,
    };
    s.projects[id] = p;
    this.event('project.created', { projectId: id, templateId: init.templateId, hash: p.versions[0]!.hash });
    return p;
  }

  transition(p: Project, to: ProjectStatus, note?: string): void {
    if (!TRANSITIONS[p.status].includes(to)) throw new TransitionError(`переход ${p.status} → ${to} недопустим`);
    const at = this.nowIso();
    p.history.push({ at, from: p.status, to, note });
    this.event('project.transition', { projectId: p.id, from: p.status, to, note });
    p.status = to;
    p.updatedAt = at;
    p.token = newToken();
  }

  /**
   * Идемпотентная постановка задачи. Если задача с тем же ключом уже есть и не отменена/не провалена —
   * возвращается она (created=false). Платная задача требует согласованного бюджета.
   */
  enqueue(
    s: BotState,
    spec: { kind: JobKind; projectId: string; version: number; scriptHash: string; paid: boolean; approvedBudgetRub?: number },
    renderRevision?: string,
  ): { job: Job; created: boolean } {
    const key = `${spec.kind}:${spec.projectId}:${spec.scriptHash}${renderRevision ? `:${renderRevision}` : ''}`;
    const existing = Object.values(s.jobs).find((j) => j.key === key && j.status !== 'cancelled' && j.status !== 'failed');
    if (existing) return { job: existing, created: false };
    if (spec.paid && !(spec.approvedBudgetRub !== undefined && spec.approvedBudgetRub > 0)) {
      throw new CfError('платная задача без согласованного бюджета не ставится в очередь', 'BOT_BUDGET');
    }
    s.seq += 1;
    const job: Job = { id: `j${s.seq}`, key, ...spec, status: 'queued', attempts: 0, createdAt: this.nowIso() };
    s.jobs[job.id] = job;
    this.event('job.queued', { jobId: job.id, key, paid: job.paid });
    return { job, created: true };
  }

  nextQueued(s: BotState, kind: JobKind): Job | undefined {
    return Object.values(s.jobs)
      .filter((j) => j.kind === kind && j.status === 'queued')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || Number(a.id.slice(1)) - Number(b.id.slice(1)))[0];
  }

  /**
   * Восстановление после перезапуска контейнера: задачи в статусе running прерваны.
   *  - бесплатные (рендер) возвращаются в очередь, не более MAX_RENDER_ATTEMPTS попыток;
   *  - платные переводятся в needs_attention: повторной оплаты без владельца нет.
   */
  recover(s: BotState): { requeued: string[]; attention: string[] } {
    const requeued: string[] = [];
    const attention: string[] = [];
    for (const j of Object.values(s.jobs)) {
      if (j.status !== 'running') continue;
      const p = s.projects[j.projectId];
      const restarts = (j.restarts ?? 0) + 1;
      if (!j.paid && restarts <= MAX_RESTART_RESUMES) {
        j.status = 'queued';
        j.restarts = restarts;
        j.error = 'прервано перезапуском сервера — продолжение';
        if (p && p.status === 'rendering') this.transition(p, 'script_approved', 'перезапуск: рендер возвращён в очередь');
        requeued.push(j.id);
      } else {
        j.status = 'needs_attention';
        j.finishedAt = this.nowIso();
        j.error = j.paid ? 'прервано на платном шаге — автоматический повтор запрещён' : 'рендер прерывался перезапуском несколько раз — нужен владелец';
        if (p && TRANSITIONS[p.status].includes('needs_attention')) this.transition(p, 'needs_attention', j.error);
        attention.push(j.id);
      }
      this.event('job.recovered', { jobId: j.id, status: j.status });
    }
    return { requeued, attention };
  }

  /** Отмечает update_id обработанным. Возвращает false, если он уже был обработан. */
  markUpdate(s: BotState, updateId: number): boolean {
    if (updateId < s.offset || s.processedUpdates.includes(updateId)) return false;
    s.processedUpdates.push(updateId);
    if (s.processedUpdates.length > MAX_PROCESSED) s.processedUpdates.splice(0, s.processedUpdates.length - MAX_PROCESSED);
    s.offset = Math.max(s.offset, updateId + 1);
    return true;
  }
}

export function currentVersion(p: Project) {
  const v = p.versions.find((x) => x.v === p.currentVersion);
  if (!v) throw new CfError(`у проекта ${p.id} нет версии ${p.currentVersion}`, 'BOT_STATE');
  return v;
}
