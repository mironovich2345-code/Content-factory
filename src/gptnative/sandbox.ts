import { spawn } from 'node:child_process';
import { chmodSync, chownSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * CF-09: изолированное исполнение недоверенного кода. Весь процесс рендера (Node-бандлер, Chromium, код анимации)
 * запускается в отдельных пространствах Linux (unshare): без сети (только loopback для внутреннего сервера Remotion),
 * со своей таблицей процессов и своим /proc, с пустой средой (без переменных окружения родителя), под
 * непривилегированным пользователем nobody, с урезанными привилегиями, с лимитами CPU/файла/процессов/времени.
 * Каталоги с секретами и данными закрыты пустыми tmpfs; записывать можно только рабочий каталог запуска.
 *
 * Чего изоляция НЕ даёт (честно): лимита оперативной памяти — он задаётся лимитом контейнера (Railway); и защиты от
 * уязвимости ядра/Chromium. Если unshare недоступен (нет CAP_SYS_ADMIN), запуск ОТКАЗЫВАЕТСЯ, а не идёт без изоляции.
 */
export class SandboxUnavailableError extends Error {}

export interface SandboxOptions {
  /** Единственный записываемый каталог (будет передан пользователю nobody). */
  workDir: string;
  /** Каталог проекта (только чтение для nobody). */
  projectRoot: string;
  /** Каталоги, которые закрываются пустым tmpfs (секреты, тома данных). */
  hideDirs?: string[];
  /** Файлы, которые закрываются /dev/null (например, .env). */
  hideFiles?: string[];
  cpuSec?: number;
  wallSec?: number;
  fileMb?: number;
  procs?: number;
  /** Дополнительные переменные среды для дочернего процесса (только явно разрешённые, без секретов). */
  env?: Record<string, string>;
  /** Команда внутри песочницы (argv). */
  argv: string[];
  onOutput?: (chunk: string) => void;
}

export interface SandboxResult { code: number | null; signal: string | null; output: string; ms: number; timedOut: boolean }

const LO_UP = "import socket,fcntl,struct;s=socket.socket(2,2);r=fcntl.ioctl(s,0x8913,struct.pack('16sH14x',b'lo',0));f=struct.unpack('16sH14x',r)[1]|1;fcntl.ioctl(s,0x8914,struct.pack('16sH14x',b'lo',f))";
const NOBODY = 65534;

/** Проверка, что изоляция возможна на этой инфраструктуре (без запуска кода). */
export async function sandboxAvailable(): Promise<{ ok: boolean; reason?: string }> {
  try {
    const r = await runSandboxed({ workDir: await prepareProbeDir(), projectRoot: process.cwd(), argv: ['/bin/true'], wallSec: 20, cpuSec: 10 });
    return r.code === 0 ? { ok: true } : { ok: false, reason: `unshare вернул код ${r.code}: ${r.output.slice(0, 200)}` };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

async function prepareProbeDir(): Promise<string> {
  const d = path.join(process.env.TMPDIR ?? '/tmp', `cf09-probe-${process.pid}`);
  mkdirSync(d, { recursive: true });
  return d;
}

export function prepareWorkDir(workDir: string): void {
  mkdirSync(workDir, { recursive: true });
  // nobody должен дойти до рабочего каталога: родителям добавляется только право прохода (x), чтение их содержимого не открывается
  for (let d = path.dirname(path.resolve(workDir)); d !== path.dirname(d); d = path.dirname(d)) {
    try { const m = statSync(d).mode; if (!(m & 0o001)) chmodSync(d, m | 0o001); } catch { /* ignore */ }
  }
  for (const sub of ['home', 'tmp']) mkdirSync(path.join(workDir, sub), { recursive: true });
  const walk = (d: string) => {
    try { chownSync(d, NOBODY, NOBODY); chmodSync(d, 0o755); } catch { /* уже принадлежит */ }
    for (const e of readdirSync(d)) {
      const f = path.join(d, e);
      if (statSync(f).isDirectory()) walk(f);
      else { try { chownSync(f, NOBODY, NOBODY); } catch { /* ignore */ } }
    }
  };
  walk(workDir);
}

export function buildSandboxScript(o: SandboxOptions): { cmd: string; args: string[] } {
  const hideDirs = (o.hideDirs ?? []).filter((d) => existsSync(d));
  const hideFiles = (o.hideFiles ?? []).filter((f) => existsSync(f));
  const cache = path.join(o.projectRoot, 'node_modules', '.cache');
  const env = { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: path.join(o.workDir, 'home'), TMPDIR: path.join(o.workDir, 'tmp'), LANG: 'C.UTF-8', ...(o.env ?? {}) };
  const envArgs = Object.entries(env).map(([k, v]) => `${k}=${v}`);
  const script = [
    'set -eu',
    `python3 -I -c "${LO_UP}"`,
    'mount -t proc proc /proc',
    ...hideDirs.map((d) => `mount -t tmpfs -o mode=0700 tmpfs ${JSON.stringify(d)}`),
    ...hideFiles.map((f) => `mount --bind /dev/null ${JSON.stringify(f)}`),
    // кеш webpack пишется внутрь node_modules: даём временный изолированный tmpfs, проект остаётся только для чтения
    `mkdir -p ${JSON.stringify(cache)} 2>/dev/null || true`,
    `mount -t tmpfs -o mode=1777 tmpfs ${JSON.stringify(cache)} 2>/dev/null || true`,
    `exec setpriv --reuid=${NOBODY} --regid=${NOBODY} --clear-groups --no-new-privs --inh-caps=-all --bounding-set=-all -- ` +
      `prlimit --cpu=${o.cpuSec ?? 900} --fsize=${(o.fileMb ?? 400) * 1024 * 1024} --nofile=4096 --nproc=${o.procs ?? 1024} --core=0 -- ` +
      `timeout --signal=KILL ${o.wallSec ?? 1200} env -i ${envArgs.map((a) => JSON.stringify(a)).join(' ')} ${o.argv.map((a) => JSON.stringify(a)).join(' ')}`,
  ].join('\n');
  return { cmd: 'unshare', args: ['--mount', '--pid', '--fork', '--net', '--ipc', '--uts', '--kill-child', '--mount-proc=/proc', 'sh', '-c', script] };
}

export function runSandboxed(o: SandboxOptions): Promise<SandboxResult> {
  const started = Date.now();
  const { cmd, args } = buildSandboxScript(o);
  return new Promise((resolve, reject) => {
    // среда родителя НЕ передаётся: ни ключей API, ни токенов, ни путей к данным
    const child = spawn(cmd, args, { env: { PATH: '/usr/local/bin:/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const grab = (b: Buffer) => { const s = b.toString('utf8'); output = (output + s).slice(-20_000); o.onOutput?.(s); };
    child.stdout.on('data', grab);
    child.stderr.on('data', grab);
    child.on('error', (e) => reject(new SandboxUnavailableError(`unshare недоступен: ${e.message}`)));
    child.on('close', (code, signal) => {
      if (code !== 0 && /unshare: .*(Operation not permitted|Permission denied|Invalid argument)/.test(output)) {
        reject(new SandboxUnavailableError(`изоляция невозможна на этой инфраструктуре: ${output.split('\n').find((l) => l.startsWith('unshare'))}`));
        return;
      }
      resolve({ code, signal, output, ms: Date.now() - started, timedOut: signal === 'SIGKILL' || code === 137 });
    });
  });
}

/**
 * Прямой запуск БЕЗ unshare — только для внешнего исполнителя CF-09.4, который сам является одноразовым контейнером без сети,
 * секретов и данных production. Отказывается работать, если в среде есть ключи/токены; Railway-процесс его не использует.
 */
export function runDirect(o: SandboxOptions): Promise<SandboxResult> {
  const started = Date.now();
  const leaked = Object.keys(process.env).filter((k) => /(API_KEY|TOKEN|SECRET|PASSWORD)/i.test(k) && process.env[k]);
  if (leaked.length) return Promise.reject(new Error(`внешний исполнитель отказывается работать: в среде есть секреты (${leaked.join(', ')})`));
  mkdirSync(path.join(o.workDir, 'home'), { recursive: true });
  mkdirSync(path.join(o.workDir, 'tmp'), { recursive: true });
  return new Promise((resolve, reject) => {
    const [cmd, ...args] = o.argv;
    const child = spawn(cmd!, args, { cwd: o.workDir, env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: path.join(o.workDir, 'home'), TMPDIR: path.join(o.workDir, 'tmp'), LANG: 'C.UTF-8', ...(o.env ?? {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, (o.wallSec ?? 1200) * 1000);
    const grab = (b: Buffer) => { output = (output + b.toString('utf8')).slice(-20_000); };
    child.stdout.on('data', grab);
    child.stderr.on('data', grab);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, output, ms: Date.now() - started, timedOut }); });
  });
}
