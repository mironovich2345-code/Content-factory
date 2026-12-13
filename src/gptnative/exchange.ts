import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * CF-09.6: автоматический обмен Railway ↔ изолированный исполнитель БЕЗ ручной передачи архивов.
 * Модель «исполнитель сам забирает работу» (pull): исполнитель — внешний хост с Docker, наружу ходит только его лёгкий агент
 * (agent.ts); входящих портов у исполнителя нет. Railway хранит очередь пакетов на диске и отдаёт их агенту по узкому токену.
 * Токен даёт доступ ТОЛЬКО к очереди обмена (3 действия), не к данным, ключам и ботy. Сам сгенерированный код выполняется
 * внутри контейнера `--network none` без переменных окружения с секретами: токен агента в контейнер не передаётся.
 * Модуль — библиотека: HTTP-маршрут подключается к серверу только после согласования (CF09_EXEC_TOKEN не задан → обмен выключен).
 */
export const PKG_NAME = /^cf09-scenes-(p\d+(?:-luna|-astra)?)-v(\d+)-(stills|final)\.tgz$/;
export const RESULT_NAME = /^cf09-frames-(p\d+(?:-luna|-astra)?)-v(\d+)-(stills|final)\.tgz$/;
export const MAX_PKG = 30 * 1024 * 1024;
export const MAX_RESULT = 20 * 1024 * 1024;
const LEASE_MS = 20 * 60_000;

export interface ExecJob { jobId: string; id: string; version: number; want: 'stills' | 'final'; pkgName: string; sha256: string; createdAt: string; leasedUntil?: number; done?: boolean }
export type ResultListener = (r: { jobId: string; id: string; resultFile: string }) => void | Promise<void>;

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

export class ExecExchange {
  private listeners: ResultListener[] = [];
  /** token — общий секрет агента (из env Railway). Пусто → обмен выключен, любой запрос отклоняется. */
  constructor(private readonly dir: string, private readonly token: string | undefined, private readonly now: () => number = Date.now) { mkdirSync(path.join(dir, 'jobs'), { recursive: true }); mkdirSync(path.join(dir, 'results'), { recursive: true }); }
  onResult(l: ResultListener): void { this.listeners.push(l); }
  get enabled(): boolean { return !!this.token && this.token.length >= 24; }

  authorize(header: string | undefined): boolean {
    if (!this.enabled) return false;
    const m = /^Bearer\s+(.+)$/.exec(header ?? '');
    if (!m) return false;
    const a = createHash('sha256').update(m[1]!.trim()).digest(), b = createHash('sha256').update(this.token!).digest();
    return timingSafeEqual(a, b);
  }
  /** Подпись задания: загрузка результата привязана к выданному заданию, чужой jobId не подойдёт. */
  private sig(jobId: string): string { return createHmac('sha256', this.token ?? '').update(jobId).digest('hex').slice(0, 32); }
  private jf(jobId: string) { return path.join(this.dir, 'jobs', `${jobId}.json`); }
  private read(jobId: string): ExecJob | undefined { return /^[\w-]+$/.test(jobId) && existsSync(this.jf(jobId)) ? (JSON.parse(readFileSync(this.jf(jobId), 'utf8')) as ExecJob) : undefined; }
  private write(j: ExecJob) { const t = `${this.jf(j.jobId)}.tmp`; writeFileSync(t, JSON.stringify(j)); renameSync(t, this.jf(j.jobId)); }

  /** Бот кладёт готовый пакет в очередь вместо отправки в Telegram. Повторная постановка той же версии идемпотентна. */
  enqueue(pkgFile: string): ExecJob {
    const name = path.basename(pkgFile);
    const m = PKG_NAME.exec(name);
    if (!m) throw new Error(`имя пакета «${name}» не соответствует cf09-scenes-pNN-vN-stills|final.tgz`);
    const size = statSync(pkgFile).size;
    if (size > MAX_PKG) throw new Error('пакет слишком большой');
    const jobId = `${m[1]}-v${m[2]}-${m[3]}`;
    const prev = this.read(jobId);
    if (prev) return prev;
    copyFileSync(pkgFile, path.join(this.dir, 'jobs', name));
    const j: ExecJob = { jobId, id: m[1]!, version: Number(m[2]), want: m[3] as 'stills' | 'final', pkgName: name, sha256: sha(readFileSync(pkgFile)), createdAt: new Date(this.now()).toISOString() };
    this.write(j);
    return j;
  }

  /** Агент забирает следующее невыполненное задание (аренда 20 мин: упавший исполнитель не блокирует очередь). */
  claim(): (ExecJob & { sig: string }) | undefined {
    const t = this.now();
    for (const f of readdirSync(path.join(this.dir, 'jobs')).filter((x) => x.endsWith('.json')).sort()) {
      const j = this.read(f.slice(0, -5));
      if (!j || j.done || (j.leasedUntil && j.leasedUntil > t)) continue;
      j.leasedUntil = t + LEASE_MS; this.write(j);
      return { ...j, sig: this.sig(j.jobId) };
    }
    return undefined;
  }
  packagePath(jobId: string): string | undefined { const j = this.read(jobId); return j && !j.done ? path.join(this.dir, 'jobs', j.pkgName) : undefined; }

  /** Агент сдаёт архив кадров. Проверяются: подпись задания, имя, размер, формат gzip; содержимое проверяет safeUnpack при приёме. */
  async complete(jobId: string, sig: string, filename: string, body: Buffer): Promise<{ ok: boolean; error?: string }> {
    const j = this.read(jobId);
    if (!j || j.done) return { ok: false, error: 'задание не найдено или уже выполнено' };
    const a = Buffer.from(sig), b = Buffer.from(this.sig(jobId));
    if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, error: 'подпись задания неверна' };
    const m = RESULT_NAME.exec(filename);
    if (!m || m[1] !== j.id || Number(m[2]) !== j.version || m[3] !== j.want) return { ok: false, error: 'имя результата не соответствует заданию' };
    if (body.length > MAX_RESULT || body.length < 20 || body[0] !== 0x1f || body[1] !== 0x8b) return { ok: false, error: 'результат не gzip или слишком большой' };
    const out = path.join(this.dir, 'results', filename);
    writeFileSync(out, body);
    j.done = true; this.write(j);
    for (const l of this.listeners) await l({ jobId, id: j.id, resultFile: out });
    return { ok: true };
  }
}

export interface HttpReq { method: string; path: string; authorization?: string; filename?: string; sig?: string; body?: Buffer }
export interface HttpRes { status: number; json?: unknown; file?: string }

/** Маршруты обмена: GET /cf09/exec/next, GET /cf09/exec/pkg/<jobId>, POST /cf09/exec/result/<jobId>. Не подключены к серверу без согласования. */
export async function handleExec(x: ExecExchange, r: HttpReq): Promise<HttpRes | undefined> {
  if (!r.path.startsWith('/cf09/exec/')) return undefined;
  if (!x.authorize(r.authorization)) return { status: 401, json: { error: 'UNAUTHORIZED' } };
  if (r.method === 'GET' && r.path === '/cf09/exec/next') { const j = x.claim(); return j ? { status: 200, json: j } : { status: 204 }; }
  const pk = /^\/cf09\/exec\/pkg\/([\w-]+)$/.exec(r.path);
  if (r.method === 'GET' && pk) { const f = x.packagePath(pk[1]!); return f ? { status: 200, file: f } : { status: 404, json: { error: 'NOT_FOUND' } }; }
  const rs = /^\/cf09\/exec\/result\/([\w-]+)$/.exec(r.path);
  if (r.method === 'POST' && rs) {
    const c = await x.complete(rs[1]!, r.sig ?? '', r.filename ?? '', r.body ?? Buffer.alloc(0));
    return c.ok ? { status: 200, json: { ok: true } } : { status: 400, json: c };
  }
  return { status: 404, json: { error: 'NOT_FOUND' } };
}
