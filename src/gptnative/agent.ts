import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * Rootless Docker: root контейнера = пользователь cfagent хоста, а пользователь 10001 контейнера = подчинённый UID (subuid) хоста.
 * Поэтому (1) каталог результатов должен быть доступен на запись UID 10001, а пакет — на чтение; (2) файлы, созданные контейнером,
 * принадлежат subuid и обычный rm пользователя cfagent их не удалит — уборка выполняется «изнутри» одноразовым контейнером
 * (root контейнера владеет своим диапазоном subuid) без сети и без привилегий хоста.
 */
export function prepareDirs(pkg: string, out: string): void {
  chmodSync(pkg, 0o644);
  chmodSync(out, 0o777);
}

export async function cleanupWork(work: string, image: string, exec: (args: string[]) => Promise<unknown> = (a) => run('docker', a, { timeout: 120_000 })): Promise<void> {
  try { rmSync(work, { recursive: true, force: true }); } catch { /* файлы subuid — убираем контейнером */ }
  if (!existsSync(work)) return;
  await exec(['run', '--rm', '--network', 'none', '--cap-drop', 'ALL', '--cap-add', 'DAC_OVERRIDE', '--cap-add', 'FOWNER', '--security-opt', 'no-new-privileges', '--user', '0:0', '--memory', '256m', '-v', `${work}:/w`, '--entrypoint', 'sh', image, '-c', 'rm -rf /w/* /w/.[!.]* 2>/dev/null; true']);
  rmSync(work, { recursive: true, force: true });
}

/**
 * CF-09.6: агент внешнего исполнителя. Работает на хосте с Docker, держит ТОЛЬКО узкий токен обмена (CF09_EXEC_TOKEN).
 * Забирает пакет у Railway, запускает код сцен в одноразовом контейнере БЕЗ сети и БЕЗ секретов (токен в контейнер не передаётся),
 * возвращает архив кадров. Исходящие запросы — только к CF09_EXEC_URL; входящих портов нет.
 */
export interface AgentCfg { baseUrl: string; token: string; image: string; worker?: string; minFreeMb?: number; fetchFn?: typeof fetch; container?: (pkg: string, outDir: string) => Promise<void>; cleanupExec?: (args: string[]) => Promise<unknown>; freeMb?: () => number }

const freeMbDefault = (): number => { try { const s = statfsSync(os.tmpdir()); return Math.floor((Number(s.bavail) * Number(s.bsize)) / 1048576); } catch { return Number.MAX_SAFE_INTEGER; } };

/** Строгий список аргументов контейнера: сеть выключена, ФС только для чтения, без capabilities, лимиты ресурсов, окружение — только перечисленное. */
export const dockerArgs = (image: string, pkg: string, outDir: string): string[] => [
  'run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
  '--memory', '3g', '--cpus', '2', '--pids-limit', '512', '--tmpfs', '/tmp:rw,size=1g', '--user', '10001:10001',
  '-e', 'CF09_EXECUTOR_CONTAINER=1', '-e', 'HOME=/tmp', '-e', 'REMOTION_BROWSER_EXECUTABLE=/usr/bin/chromium',
  '-v', `${pkg}:/work/in.tgz:ro`, '-v', `${outDir}:/work/out`, '--entrypoint', 'node', image, '/app/dist/gptnative/executor.js', '/work/in.tgz', '/work/out',
];

export async function runOnce(c: AgentCfg): Promise<'idle' | 'done' | 'no-disk'> {
  const f = c.fetchFn ?? fetch;
  const h = { authorization: `Bearer ${c.token}` };
  const free = (c.freeMb ?? freeMbDefault)();
  // мало места: задания не берём (но связь с Railway поддерживаем — мониторинг увидит нехватку диска)
  const hold = free < (c.minFreeMb ?? 1500);
  const nx = await f(`${c.baseUrl}/cf09/exec/next?worker=${encodeURIComponent(c.worker ?? 'agent')}&free=${free}${hold ? '&hold=1' : ''}`, { headers: h });
  if (hold) return 'no-disk'; // только сигнал жизни: задание не арендуется
  if (nx.status === 204) return 'idle';
  if (!nx.ok) throw new Error(`обмен: next → HTTP ${nx.status}`);
  const job = (await nx.json()) as { jobId: string; sig: string; sha256: string; pkgName: string };
  if (!/^[\w-]+$/.test(job.jobId) || !/^cf09-scenes-p\d+(?:-luna|-astra)?-v\d+-(?:stills|final)\.tgz$/.test(job.pkgName)) throw new Error('обмен: недопустимое имя задания');
  const pk = await f(`${c.baseUrl}/cf09/exec/pkg/${job.jobId}`, { headers: h });
  if (!pk.ok) throw new Error(`обмен: пакет → HTTP ${pk.status}`);
  const buf = Buffer.from(await pk.arrayBuffer());
  if (createHash('sha256').update(buf).digest('hex') !== job.sha256) throw new Error('обмен: контрольная сумма пакета не совпала');
  const work = mkdtempSync(path.join(os.tmpdir(), 'cf09-agent-'));
  const fail = async (reason: string) => { try { await f(`${c.baseUrl}/cf09/exec/fail/${job.jobId}`, { method: 'POST', headers: { ...h, 'x-job-sig': job.sig }, body: reason.slice(0, 300) }); } catch { /* связь пропала — аренда истечёт сама */ } };
  try {
    const pkg = path.join(work, job.pkgName); writeFileSync(pkg, buf);
    const out = path.join(work, 'out'); mkdirSync(out); prepareDirs(pkg, out);
    try {
      await (c.container ?? (async (p, o) => { await run('docker', dockerArgs(c.image, p, o), { timeout: 25 * 60_000, maxBuffer: 8_000_000 }); }))(pkg, out);
    } catch (e) { await fail(`контейнер завершился с ошибкой: ${(e as Error).message}`); throw e; }
    const res = readdirSync(out).find((x) => /^cf09-frames-.*\.tgz$/.test(x));
    if (!res) { await fail('исполнитель не вернул архив кадров'); throw new Error('исполнитель не вернул архив кадров'); }
    const up = await f(`${c.baseUrl}/cf09/exec/result/${job.jobId}`, { method: 'POST', headers: { ...h, 'x-job-sig': job.sig, 'x-filename': res, 'content-type': 'application/gzip' }, body: readFileSync(path.join(out, res)) });
    if (!up.ok) throw new Error(`обмен: результат → HTTP ${up.status}`);
  } finally { await cleanupWork(work, c.image, c.cleanupExec).catch(() => undefined); } // временные файлы убираются всегда, в том числе файлы subuid
  return 'done';
}

/** Самопроверка на VM: реальный контейнер на локальном пакете, без обмена с Railway; проверяет результат и уборку. */
export async function selfTest(pkgFile: string, image: string): Promise<string> {
  const work = mkdtempSync(path.join(os.tmpdir(), 'cf09-agent-'));
  let msg: string;
  try {
    const pkg = path.join(work, path.basename(pkgFile)); writeFileSync(pkg, readFileSync(pkgFile));
    const out = path.join(work, 'out'); mkdirSync(out); prepareDirs(pkg, out);
    const t0 = Date.now();
    await run('docker', dockerArgs(image, pkg, out), { timeout: 25 * 60_000, maxBuffer: 8_000_000 });
    const res = readdirSync(out).find((x) => /^cf09-frames-.*\.tgz$/.test(x));
    if (!res) throw new Error('контейнер не вернул архив кадров');
    const { stdout } = await run('tar', ['-tzf', path.join(out, res)]);
    const jpgs = stdout.split('\n').filter((l) => l.endsWith('.jpg')).length;
    if (jpgs < 1) throw new Error('в архиве нет кадров');
    msg = `OK: ${res}, кадров ${jpgs}, ${Math.round((Date.now() - t0) / 1000)} с`;
  } finally {
    await cleanupWork(work, image);
  }
  if (existsSync(work)) throw new Error(`временный каталог не удалён: ${work}`);
  return msg;
}

if (process.argv[1] && /agent\.(js|ts)$/.test(process.argv[1]) && process.argv[2] === '--selftest') {
  const pkg = process.argv[3];
  if (!pkg) { console.error('Использование: agent --selftest <cf09-scenes-….tgz>'); process.exit(2); }
  selfTest(pkg, process.env.CF09_EXEC_IMAGE ?? 'cf-exec').then((m) => { console.log(m); console.log('CLEANUP_OK'); }).catch((e) => { console.error(`SELFTEST_FAIL: ${(e as Error).message}`); process.exit(1); });
} else if (process.argv[1] && /agent\.(js|ts)$/.test(process.argv[1])) {
  const baseUrl = process.env.CF09_EXEC_URL, token = process.env.CF09_EXEC_TOKEN;
  if (!baseUrl || !token) { console.error('Нужны CF09_EXEC_URL и CF09_EXEC_TOKEN'); process.exit(2); }
  for (;;) {
    try { const r = await runOnce({ baseUrl, token, image: process.env.CF09_EXEC_IMAGE ?? 'cf-exec', worker: process.env.CF09_WORKER_ID ?? os.hostname() }); if (r !== 'done') await new Promise((rr) => setTimeout(rr, r === 'no-disk' ? 60_000 : 15_000)); }
    catch (e) { console.error(`[agent] ${(e as Error).message}`); await new Promise((r) => setTimeout(r, 30_000)); }
  }
}
