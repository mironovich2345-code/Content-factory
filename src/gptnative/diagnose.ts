import { spawn } from 'node:child_process';

/**
 * CF-09.8.1: диагностика отказов исполнителя. Различает ошибки TSX, Chromium, нехватку памяти, таймауты и инфраструктуру.
 * Текст ошибок берётся из stdout/stderr контейнера и error.txt исполнителя; секретов в контейнере нет.
 */
export type FailClass = 'tsx' | 'chromium' | 'oom' | 'timeout' | 'infra' | 'unknown';
export const CLASS_RU: Record<FailClass, string> = { tsx: 'ошибка кода сцены (TSX)', chromium: 'ошибка Chromium/браузера', oom: 'нехватка памяти', timeout: 'превышено время', infra: 'ошибка инфраструктуры (Docker/диск/права)', unknown: 'причина не определена' };
export interface ContainerRun { code: number | null; signal: string | null; timedOut: boolean; durationMs: number; stdout: string; stderr: string }

export function classifyFailure(text: string, o: { code?: number | null; signal?: string | null; timedOut?: boolean } = {}): FailClass {
  if (o.timedOut || /таймаут|timed? ?out|ETIMEDOUT|превышено время|Timeout exceeded|delayRender/i.test(text) && !/SyntaxError/.test(text)) return 'timeout';
  if (o.code === 137 || o.signal === 'SIGKILL' || /out of memory|OOM|ENOMEM|Killed\b|heap out of memory|Cannot allocate memory|нехватк\w+ памяти/i.test(text)) return 'oom';
  if (/Cannot connect to the Docker daemon|docker: Error response|Unable to find image|No such image|OCI runtime|cgroup|No space left|ENOSPC|permission denied|EACCES|EPERM|mount|read-only file system|failed to create shim|netns|rootlesskit|newuidmap/i.test(text)) return 'infra';
  if (/не прошла проверку кода|SyntaxError|TypeError|ReferenceError|RangeError|esbuild|Could not resolve|Module not found|is not defined|is not a function|Unexpected token|Cannot read propert|TS\d{4}|Error: Element type is invalid|Invalid hook call|React/i.test(text)) return 'tsx';
  if (/chrom(e|ium)|Target closed|Failed to launch|browser|puppeteer|CDP|libnss|GPU|zygote|headless|renderer process|Page crashed/i.test(text)) return 'chromium';
  return 'unknown';
}

const tail = (s: string, n: number) => (s.length > n ? `…${s.slice(-n)}` : s).replace(/\s+$/g, '');

/** Содержательная причина: класс, код, сигнал, длительность, хвосты stderr/stdout. Без команды запуска. */
export function describeRun(r: ContainerRun, cls: FailClass = classifyFailure(`${r.stderr}\n${r.stdout}`, r), errorTxt?: string): string {
  return [
    `[${cls}] ${CLASS_RU[cls]}; код=${r.code ?? 'нет'}; сигнал=${r.signal ?? 'нет'}; ${r.timedOut ? 'по таймауту; ' : ''}длительность=${(r.durationMs / 1000).toFixed(1)} с`,
    errorTxt ? `error.txt: ${tail(errorTxt, 500)}` : '',
    r.stderr.trim() ? `stderr: ${tail(r.stderr.trim(), 700)}` : '',
    r.stdout.trim() ? `stdout: ${tail(r.stdout.trim(), 400)}` : '',
  ].filter(Boolean).join('\n').slice(0, 1800);
}

/** Запуск контейнера с полным захватом результата. Не бросает исключение при ненулевом коде; по таймауту убивает контейнер по имени. */
export function runContainer(args: string[], opts: { timeoutMs: number; name?: string; docker?: string }): Promise<ContainerRun> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let out = ''; let err = ''; let timedOut = false; let done = false;
    const cap = (s: string, add: Buffer) => { const x = s + add.toString('utf8'); return x.length > 64_000 ? x.slice(-64_000) : x; };
    const ch = spawn(opts.docker ?? 'docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    ch.stdout.on('data', (b: Buffer) => { out = cap(out, b); });
    ch.stderr.on('data', (b: Buffer) => { err = cap(err, b); });
    const timer = setTimeout(() => {
      timedOut = true;
      if (opts.name) spawn(opts.docker ?? 'docker', ['kill', opts.name], { stdio: 'ignore' }).on('error', () => undefined);
      ch.kill('SIGKILL');
      setTimeout(() => finish(null, 'SIGKILL'), 1500); // потомки могут держать каналы открытыми — результат не ждём бесконечно
    }, opts.timeoutMs);
    const finish = (code: number | null, signal: string | null, extra = '') => { if (done) return; done = true; clearTimeout(timer); resolve({ code, signal, timedOut, durationMs: Date.now() - t0, stdout: out, stderr: err + extra }); };
    ch.on('error', (e) => finish(null, null, `\nне удалось запустить docker: ${e.message}`));
    ch.on('close', (code, signal) => finish(code, signal));
  });
}
