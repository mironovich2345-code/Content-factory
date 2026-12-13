import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * CF-09.7: автоматический обмен Railway ↔ внешний исполнитель (вариант B: отдельная VM с Docker) без ручной пересылки архивов.
 * Исполнитель САМ забирает работу (pull): входящих портов у него нет, наружу ходит только лёгкий агент (agent.ts).
 * Railway хранит очередь на диске (переживает перезапуск), выдаёт задания агенту по узкому ОТЗЫВАЕМОМУ токену.
 * Токен даёт доступ только к очереди обмена (next / pkg / result / fail / status), не к данным, ключам, боту.
 * Задание помечается выполненным ТОЛЬКО после успешной обработки результата; при сбое результат хранится и обрабатывается повторно
 * (повторная оплата QC исключена кешем ответа в RemoteFlow). Маршруты выключены по умолчанию (CF09_EXEC_ENABLED).
 */
export const PKG_NAME = /^cf09-scenes-(p\d+(?:-luna|-astra)?)-v(\d+)-(stills|final)\.tgz$/;
export const RESULT_NAME = /^cf09-frames-(p\d+(?:-luna|-astra)?)-v(\d+)-(stills|final)\.tgz$/;
export const MAX_PKG = 30 * 1024 * 1024;
/** Результат итогового этапа содержит MP4 (≈ 5–10 МБ) — лимит выше, чем у кадров. */
export const MAX_RESULT = 40 * 1024 * 1024;
export const LEASE_MS = 20 * 60_000;
export const MAX_LEASES = 3;
export const MAX_PROCESS_ATTEMPTS = 5;
export const MAX_RETRIES = 5;
const WORKER_STALE_MS = 5 * 60_000;
const DONE_RETENTION_MS = 6 * 3600_000;
const FAILED_RETENTION_MS = 48 * 3600_000;

export interface ExecJob {
  jobId: string; id: string; version: number; want: 'stills' | 'final'; pkgName: string; sha256: string; createdAt: string;
  leasedUntil?: number; leases?: number;
  /** Результат получен и сохранён, но ещё не обработан успешно. */
  received?: { file: string; at: string; attempts: number; lastError?: string };
  done?: boolean; doneAt?: number;
  failed?: { at: number; reason: string };
  /** CF-09.8.1: причины всех неудачных попыток (диагностика не затирается повтором) и число ручных повторов. */
  failLog?: { at: number; reason: string }[];
  retries?: number;
}
export type ResultListener = (r: { jobId: string; id: string; resultFile: string }) => void | Promise<void>;
export type FailListener = (r: { jobId: string; id: string; reason: string }) => void | Promise<void>;
export interface WorkerInfo { lastSeen: number; freeMb?: number; jobId?: string }
export interface ExchangeStatus { queued: number; leased: number; awaitingProcessing: number; done: number; failed: number; diskMb: number; maxMb: number; workers: Record<string, WorkerInfo>; executorOnline: boolean; alerts: string[] }

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const hash = (t: string) => createHash('sha256').update(t).digest();

interface TokenRec { id: string; sha256: string; note: string; createdAt: string; revoked?: boolean }

function dirSize(dir: string): number {
  let n = 0;
  for (const f of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) { const p = path.join(dir, f.name); n += f.isDirectory() ? dirSize(p) : statSync(p).size; }
  return n;
}

export class ExecExchange {
  private resultL: ResultListener[] = [];
  private failL: FailListener[] = [];
  constructor(private readonly dir: string, private readonly bootstrapToken?: string, private readonly now: () => number = Date.now, private readonly maxBytes = 1500 * 1024 * 1024, private readonly pinnedSha256?: string) {
    for (const d of ['jobs', 'results']) mkdirSync(path.join(dir, d), { recursive: true });
  }
  onResult(l: ResultListener): void { this.resultL.push(l); }
  onFailed(l: FailListener): void { this.failL.push(l); }

  // ---------------------------------------------------------------- токены (хранятся только хеши; отзыв мгновенный)
  private get tokFile() { return path.join(this.dir, 'tokens.json'); }
  private tokens(): TokenRec[] { return existsSync(this.tokFile) ? (JSON.parse(readFileSync(this.tokFile, 'utf8')) as TokenRec[]) : []; }
  private saveTokens(t: TokenRec[]) { const f = `${this.tokFile}.tmp`; writeFileSync(f, JSON.stringify(t, null, 2), { mode: 0o600 }); renameSync(f, this.tokFile); }
  /** Выдаёт новый токен агента. Открытое значение возвращается один раз и нигде не хранится. */
  issueToken(note = 'agent'): { id: string; token: string } {
    const id = randomBytes(4).toString('hex');
    const token = `cf9.${id}.${randomBytes(24).toString('base64url')}`;
    this.saveTokens([...this.tokens(), { id, sha256: sha(Buffer.from(token)), note, createdAt: new Date(this.now()).toISOString() }]);
    return { id, token };
  }
  revokeToken(id: string): boolean { const t = this.tokens(); const r = t.find((x) => x.id === id); if (!r) return false; r.revoked = true; this.saveTokens(t); return true; }
  listTokens(): { id: string; note: string; createdAt: string; revoked: boolean }[] { return this.tokens().map((t) => ({ id: t.id, note: t.note, createdAt: t.createdAt, revoked: !!t.revoked })); }
  /** Обмен включён, только если есть хотя бы один действующий токен. */
  get enabled(): boolean { return this.pinnedOk() || (!!this.bootstrapToken && this.bootstrapToken.length >= 24) || this.tokens().some((t) => !t.revoked); }

  private pinnedOk(): boolean { return !!this.pinnedSha256 && /^[0-9a-f]{64}$/.test(this.pinnedSha256); }

  authorize(header: string | undefined): boolean {
    const m = /^Bearer\s+(.+)$/.exec(header ?? '');
    if (!m) return false;
    const given = hash(m[1]!.trim());
    let ok = false;
    for (const t of this.tokens()) if (!t.revoked && timingSafeEqual(given, Buffer.from(t.sha256, 'hex'))) ok = true;
    if (this.bootstrapToken && this.bootstrapToken.length >= 24 && timingSafeEqual(given, hash(this.bootstrapToken))) ok = true;
    if (this.pinnedOk() && timingSafeEqual(given, Buffer.from(this.pinnedSha256!, 'hex'))) ok = true;
    return ok;
  }

  /** Подпись задания: сдача результата привязана к выданному заданию, чужой jobId не подойдёт. */
  private sig(jobId: string): string { return createHmac('sha256', this.secret()).update(jobId).digest('hex').slice(0, 32); }
  private secret(): string {
    const f = path.join(this.dir, '.secret');
    if (!existsSync(f)) writeFileSync(f, randomBytes(32).toString('hex'), { mode: 0o600 });
    return readFileSync(f, 'utf8');
  }
  private jf(jobId: string) { return path.join(this.dir, 'jobs', `${jobId}.json`); }
  private read(jobId: string): ExecJob | undefined { return /^[\w-]+$/.test(jobId) && existsSync(this.jf(jobId)) ? (JSON.parse(readFileSync(this.jf(jobId), 'utf8')) as ExecJob) : undefined; }
  private write(j: ExecJob) { const t = `${this.jf(j.jobId)}.tmp`; writeFileSync(t, JSON.stringify(j)); renameSync(t, this.jf(j.jobId)); }
  private all(): ExecJob[] { return readdirSync(path.join(this.dir, 'jobs')).filter((x) => x.endsWith('.json')).sort().map((f) => this.read(f.slice(0, -5))!).filter(Boolean); }

  // ---------------------------------------------------------------- рабочие процессы
  private get wf() { return path.join(this.dir, 'workers.json'); }
  private workers(): Record<string, WorkerInfo> { return existsSync(this.wf) ? (JSON.parse(readFileSync(this.wf, 'utf8')) as Record<string, WorkerInfo>) : {}; }
  heartbeat(worker: string, info: Omit<WorkerInfo, 'lastSeen'> = {}): void {
    if (!/^[\w.-]{1,40}$/.test(worker)) return;
    const w = this.workers(); w[worker] = { ...info, lastSeen: this.now() };
    const f = `${this.wf}.tmp`; writeFileSync(f, JSON.stringify(w)); renameSync(f, this.wf);
  }

  /** Бот кладёт готовый пакет в очередь. Идемпотентно: повторная постановка той же версии возвращает существующее задание. */
  enqueue(pkgFile: string): ExecJob {
    const name = path.basename(pkgFile);
    const m = PKG_NAME.exec(name);
    if (!m) throw new Error(`имя пакета «${name}» не соответствует cf09-scenes-pNN-vN-stills|final.tgz`);
    const size = statSync(pkgFile).size;
    if (size > MAX_PKG) throw new Error('пакет слишком большой');
    const jobId = `${m[1]}-v${m[2]}-${m[3]}`;
    const prev = this.read(jobId);
    if (prev) return prev;
    this.cleanup();
    if (dirSize(this.dir) + size > this.maxBytes) throw new Error('очередь обмена переполнена по дисковому пространству даже после очистки');
    copyFileSync(pkgFile, path.join(this.dir, 'jobs', name));
    const j: ExecJob = { jobId, id: m[1]!, version: Number(m[2]), want: m[3] as 'stills' | 'final', pkgName: name, sha256: sha(readFileSync(pkgFile)), createdAt: new Date(this.now()).toISOString() };
    this.write(j);
    return j;
  }

  /**
   * CF-09.8.1: безопасный повтор рендера (/cf09resend). Тот же пакет сцен, без GPT. Неудачное или завершённое задание сбрасывается в очередь
   * (история отказов сохраняется); уже ожидающее/выполняемое не дублируется. Не более MAX_RETRIES повторов на версию.
   */
  retry(pkgFile: string): ExecJob {
    const name = path.basename(pkgFile); const m = PKG_NAME.exec(name);
    if (!m) throw new Error(`имя пакета «${name}» не соответствует cf09-scenes-pNN-vN-stills|final.tgz`);
    const prev = this.read(`${m[1]}-v${m[2]}-${m[3]}`);
    if (!prev) return this.enqueue(pkgFile);
    if (!prev.failed && !prev.done) return prev;
    if ((prev.retries ?? 0) >= MAX_RETRIES) throw new Error(`исчерпан лимит повторов (${MAX_RETRIES}) для ${prev.jobId}`);
    copyFileSync(pkgFile, path.join(this.dir, 'jobs', name));
    const fresh: ExecJob = { ...prev, sha256: sha(readFileSync(pkgFile)), retries: (prev.retries ?? 0) + 1, leases: 0, createdAt: new Date(this.now()).toISOString() };
    for (const k of ['leasedUntil', 'received', 'done', 'doneAt', 'failed'] as const) delete fresh[k];
    this.write(fresh);
    return fresh;
  }

  /** Диагностика заданий для владельца: последние причины отказов. */
  failures(): { jobId: string; reason: string; at: number }[] { return this.all().flatMap((j) => (j.failLog ?? []).slice(-3).map((f) => ({ jobId: j.jobId, ...f }))); }

  /** Агент забирает следующее задание (аренда 20 мин; упавший исполнитель не блокирует очередь; не более 3 аренд на задание). */
  claim(worker = 'agent', freeMb?: number): (ExecJob & { sig: string }) | undefined {
    const t = this.now();
    this.heartbeat(worker, { ...(freeMb !== undefined ? { freeMb } : {}) });
    for (const j of this.all()) {
      if (j.done || j.failed || j.received || (j.leasedUntil && j.leasedUntil > t)) continue;
      if ((j.leases ?? 0) >= MAX_LEASES) { this.markFailed(j, `исполнитель не вернул результат за ${MAX_LEASES} попытки`); continue; }
      j.leasedUntil = t + LEASE_MS; j.leases = (j.leases ?? 0) + 1; this.write(j);
      this.heartbeat(worker, { ...(freeMb !== undefined ? { freeMb } : {}), jobId: j.jobId });
      return { ...j, sig: this.sig(j.jobId) };
    }
    return undefined;
  }
  packagePath(jobId: string): string | undefined { const j = this.read(jobId); return j && !j.done && !j.failed ? path.join(this.dir, 'jobs', j.pkgName) : undefined; }

  private markFailed(j: ExecJob, reason: string): void {
    j.failed = { at: this.now(), reason }; this.write(j);
    void Promise.all(this.failL.map((l) => l({ jobId: j.jobId, id: j.id, reason }))).catch(() => undefined);
  }

  /** Агент сообщает о сбое выполнения (контейнер упал и т.п.): аренда снимается, задание вернётся в очередь (до 3 раз). */
  fail(jobId: string, sig: string, reason: string, final = false): { ok: boolean; error?: string } {
    const j = this.read(jobId);
    if (!j || j.done || j.failed) return { ok: false, error: 'задание не найдено или завершено' };
    if (!this.sigOk(jobId, sig)) return { ok: false, error: 'подпись задания неверна' };
    j.leasedUntil = 0;
    (j.failLog ??= []).push({ at: this.now(), reason: reason.slice(0, 1500) });
    j.failLog = j.failLog.slice(-8);
    // final: агент определил детерминированную ошибку (не инфраструктуру) — повтор тем же пакетом бессмыслен
    if (final || (j.leases ?? 0) >= MAX_LEASES) this.markFailed(j, reason.slice(0, 1500)); else this.write(j);
    return { ok: true };
  }
  private sigOk(jobId: string, sig: string): boolean { const a = Buffer.from(sig), b = Buffer.from(this.sig(jobId)); return a.length === b.length && timingSafeEqual(a, b); }

  /**
   * Агент сдаёт результат. Проверяются подпись задания, имя, размер, формат gzip (содержимое проверит safeUnpack при приёме).
   * Задание становится «выполнено» только после успешной обработки; сбой обработки оставляет результат для повторной попытки.
   */
  async complete(jobId: string, sig: string, filename: string, body: Buffer): Promise<{ ok: boolean; error?: string }> {
    const j = this.read(jobId);
    if (!j || j.done || j.failed) return { ok: false, error: 'задание не найдено или уже выполнено' };
    if (j.received) return { ok: true }; // дедупликация повторной сдачи: результат уже принят
    if (!this.sigOk(jobId, sig)) return { ok: false, error: 'подпись задания неверна' };
    const m = RESULT_NAME.exec(filename);
    if (!m || m[1] !== j.id || Number(m[2]) !== j.version || m[3] !== j.want) return { ok: false, error: 'имя результата не соответствует заданию' };
    if (body.length > MAX_RESULT || body.length < 20 || body[0] !== 0x1f || body[1] !== 0x8b) return { ok: false, error: 'результат не gzip или слишком большой' };
    const out = path.join(this.dir, 'results', filename);
    writeFileSync(out, body);
    j.received = { file: out, at: new Date(this.now()).toISOString(), attempts: 0 }; this.write(j);
    await this.process(j);
    return { ok: true };
  }

  /** Обработка сохранённого результата слушателями; успех → done, сбой → результат остаётся (повтор через sweep). */
  private async process(j: ExecJob): Promise<void> {
    const rec = j.received!;
    rec.attempts++;
    try {
      for (const l of this.resultL) await l({ jobId: j.jobId, id: j.id, resultFile: rec.file });
      j.done = true; j.doneAt = this.now(); delete rec.lastError;
    } catch (e) {
      rec.lastError = (e as Error).message.slice(0, 200);
      if (rec.attempts >= MAX_PROCESS_ATTEMPTS) this.markFailed(j, `результат не обработан за ${MAX_PROCESS_ATTEMPTS} попыток: ${rec.lastError}`);
    }
    this.write(j);
  }

  /** Восстановление и уборка: повторная обработка принятых, но не обработанных результатов + очистка. Вызывается при старте и по таймеру. */
  async sweep(): Promise<{ reprocessed: number; removed: number }> {
    let reprocessed = 0;
    for (const j of this.all()) if (j.received && !j.done && !j.failed) { await this.process(j); reprocessed++; }
    return { reprocessed, removed: this.cleanup() };
  }

  /** Очистка временных архивов: выполненные — через 6 ч, неудачные — через 48 ч; при превышении диска удаляются самые старые выполненные. */
  cleanup(): number {
    const t = this.now(); let removed = 0;
    const drop = (j: ExecJob) => {
      for (const f of [path.join(this.dir, 'jobs', j.pkgName), j.received?.file, this.jf(j.jobId)]) if (f) rmSync(f, { force: true });
      removed++;
    };
    const jobs = this.all();
    for (const j of jobs) if ((j.done && t - (j.doneAt ?? t) > DONE_RETENTION_MS) || (j.failed && t - j.failed.at > FAILED_RETENTION_MS)) drop(j);
    if (dirSize(this.dir) > this.maxBytes * 0.8) for (const j of this.all().filter((x) => x.done).sort((a, b) => (a.doneAt ?? 0) - (b.doneAt ?? 0))) { if (dirSize(this.dir) <= this.maxBytes * 0.6) break; drop(j); }
    // потерянные файлы без записи задания
    for (const sub of ['jobs', 'results']) for (const f of readdirSync(path.join(this.dir, sub))) {
      const p = path.join(this.dir, sub, f);
      if (sub === 'jobs' && f.endsWith('.json')) continue;
      const owned = this.all().some((j) => j.pkgName === f || (j.received && path.basename(j.received.file) === f));
      if (!owned && t - statSync(p).mtimeMs > 3600_000) { rmSync(p, { force: true }); removed++; }
    }
    return removed;
  }

  /** Состояние обмена и исполнителя для мониторинга (владельцу и /cf09/exec/status). */
  status(): ExchangeStatus {
    const jobs = this.all(); const t = this.now();
    const workers = this.workers();
    const queued = jobs.filter((j) => !j.done && !j.failed && !j.received && !(j.leasedUntil && j.leasedUntil > t)).length;
    const leased = jobs.filter((j) => !j.done && !j.failed && !j.received && j.leasedUntil && j.leasedUntil > t).length;
    const awaitingProcessing = jobs.filter((j) => j.received && !j.done && !j.failed).length;
    const online = Object.values(workers).some((w) => t - w.lastSeen < WORKER_STALE_MS);
    const diskMb = Math.round(dirSize(this.dir) / 1048576);
    const alerts: string[] = [];
    if (!online && (queued || leased)) alerts.push('исполнитель не выходит на связь более 5 минут, а в очереди есть задания');
    if (awaitingProcessing) alerts.push(`${awaitingProcessing} результат(ов) получено, но не обработано`);
    if (jobs.some((j) => j.failed)) alerts.push(`неудачных заданий: ${jobs.filter((j) => j.failed).length}`);
    if (diskMb > (this.maxBytes / 1048576) * 0.8) alerts.push(`диск обмена заполнен на ${Math.round((diskMb / (this.maxBytes / 1048576)) * 100)} %`);
    for (const [n, w] of Object.entries(workers)) if (w.freeMb !== undefined && w.freeMb < 1024 && t - w.lastSeen < WORKER_STALE_MS) alerts.push(`у исполнителя ${n} мало места на диске (${w.freeMb} МБ)`);
    return { queued, leased, awaitingProcessing, done: jobs.filter((j) => j.done).length, failed: jobs.filter((j) => j.failed).length, diskMb, maxMb: Math.round(this.maxBytes / 1048576), workers, executorOnline: online, alerts };
  }
}

export interface HttpReq { method: string; path: string; query?: Record<string, string>; authorization?: string; filename?: string; sig?: string; body?: Buffer }
export interface HttpRes { status: number; json?: unknown; file?: string }

/**
 * Маршруты обмена: GET /cf09/exec/next?worker=&free=, GET /cf09/exec/pkg/<job>, POST /cf09/exec/result/<job>,
 * POST /cf09/exec/fail/<job>, GET /cf09/exec/status. Подключаются к серверу только при CF09_EXEC_ENABLED=true.
 */
export async function handleExec(x: ExecExchange, r: HttpReq): Promise<HttpRes | undefined> {
  if (!r.path.startsWith('/cf09/exec/')) return undefined;
  if (!x.authorize(r.authorization)) return { status: 401, json: { error: 'UNAUTHORIZED' } };
  if (r.method === 'GET' && r.path === '/cf09/exec/next') { const fr = Number(r.query?.free); if (r.query?.hold === '1') { x.heartbeat(r.query?.worker ?? 'agent', Number.isFinite(fr) ? { freeMb: fr } : {}); return { status: 204 }; } const j = x.claim(r.query?.worker ?? 'agent', Number.isFinite(fr) ? fr : undefined); return j ? { status: 200, json: j } : { status: 204 }; }
  if (r.method === 'GET' && r.path === '/cf09/exec/status') return { status: 200, json: x.status() };
  const pk = /^\/cf09\/exec\/pkg\/([\w-]+)$/.exec(r.path);
  if (r.method === 'GET' && pk) { const f = x.packagePath(pk[1]!); return f ? { status: 200, file: f } : { status: 404, json: { error: 'NOT_FOUND' } }; }
  const rs = /^\/cf09\/exec\/result\/([\w-]+)$/.exec(r.path);
  if (r.method === 'POST' && rs) {
    const c = await x.complete(rs[1]!, r.sig ?? '', r.filename ?? '', r.body ?? Buffer.alloc(0));
    return c.ok ? { status: 200, json: { ok: true } } : { status: 400, json: c };
  }
  const fl = /^\/cf09\/exec\/fail\/([\w-]+)$/.exec(r.path);
  if (r.method === 'POST' && fl) { const c = x.fail(fl[1]!, r.sig ?? '', (r.body ?? Buffer.alloc(0)).toString('utf8').slice(0, 1500), r.query?.final === '1'); return c.ok ? { status: 200, json: { ok: true } } : { status: 400, json: c }; }
  return { status: 404, json: { error: 'NOT_FOUND' } };
}

/** Общий экземпляр для сервера и бота (создаётся только при CF09_EXEC_ENABLED=true). */
let shared: ExecExchange | undefined;
export function sharedExchange(env: { CF09_EXEC_ENABLED: boolean; CF_DATA_DIR: string; CF09_EXCHANGE_MAX_MB: number; CF09_EXEC_TOKEN_SHA256?: string | undefined }, root: string): ExecExchange | undefined {
  if (!env.CF09_EXEC_ENABLED) return undefined;
  shared ??= new ExecExchange(path.join(path.resolve(root, env.CF_DATA_DIR), 'cf09', 'exchange'), undefined, Date.now, env.CF09_EXCHANGE_MAX_MB * 1024 * 1024, env.CF09_EXEC_TOKEN_SHA256);
  return shared;
}
