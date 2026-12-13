import { spawn } from 'node:child_process';

/**
 * CF-09.8.1: диагностика отказов исполнителя. Различает ошибки TSX, Chromium, нехватку памяти, таймауты и инфраструктуру.
 * Текст ошибок берётся из stdout/stderr контейнера и error.txt исполнителя; секретов в контейнере нет.
 */
export type FailClass = 'tsx' | 'chromium' | 'oom' | 'timeout' | 'infra' | 'unknown';
export const CLASS_RU: Record<FailClass, string> = { tsx: 'ошибка кода сцены (TSX)', chromium: 'ошибка Chromium/браузера', oom: 'нехватка памяти', timeout: 'превышено время', infra: 'ошибка инфраструктуры (Docker/диск/права)', unknown: 'причина не определена' };
export interface ContainerRun { code: number | null; signal: string | null; timedOut: boolean; durationMs: number; stdout: string; stderr: string }

/** Явные ошибки исполнения кода сцены: проверяются РАНЬШЕ признаков таймаута (CF-09.8.2). */
const TSX_STRONG = /не прошла проверку (?:кода|типов)|SyntaxError|TypeError:|ReferenceError:|RangeError:|Minified React error|Element type is invalid|is not defined|is not a function|Cannot read propert|TS\d{4}|Could not resolve|Module not found|Invalid hook call/i;
/**
 * Признаки настоящего таймаута. «delayRender» сам по себе НЕ признак: строка «delayRenderCall: null» есть в каждом стеке
 * ошибки Remotion (CF-AUDIT-02 §4.3) — таймаутом считается только «delayRender() … was called but not cleared after».
 */
const TIMEOUT = /таймаут|timed? ?out|ETIMEDOUT|превышено время|Timeout exceeded|was called but not cleared after/i;

export function classifyFailure(text: string, o: { code?: number | null; signal?: string | null; timedOut?: boolean } = {}): FailClass {
  if (o.timedOut) return 'timeout';
  if (o.code === 137 || o.signal === 'SIGKILL' || /out of memory|OOM|ENOMEM|Killed\b|heap out of memory|Cannot allocate memory|нехватк\w+ памяти/i.test(text)) return 'oom';
  if (TSX_STRONG.test(text)) return 'tsx';
  if (TIMEOUT.test(text)) return 'timeout';
  if (/Cannot connect to the Docker daemon|docker: Error response|Unable to find image|No such image|OCI runtime|cgroup|No space left|ENOSPC|permission denied|EACCES|EPERM|mount|read-only file system|failed to create shim|netns|rootlesskit|newuidmap/i.test(text)) return 'infra';
  if (/esbuild|React/i.test(text)) return 'tsx';
  if (/chrom(e|ium)|Target closed|Failed to launch|browser|puppeteer|CDP|libnss|GPU|zygote|headless|renderer process|Page crashed/i.test(text)) return 'chromium';
  return 'unknown';
}

/** Признаки строки с сообщением об ошибке (а не стека bundle.js). */
const ERR_LINE = /Error\b|Exception|TypeError|ReferenceError|SyntaxError|RangeError|Minified React error|Cannot read propert|is not defined|is not a function|not exported|Could not resolve|Module not found|Timeout|timed? ?out|was called but not cleared|Killed|out of memory|ENOMEM|ENOSPC|Failed to launch|Page crashed|Target closed|не прошла|не удался|ошибка/i;
const STACK_LINE = /^[\w.]+\($|^\s*at\s|^\s*\d+\s*\||bundle\.js:\d|^\s*[\^~]+\s*$/;

/**
 * CF-09.8.2: выдержка из вывода рендера для error.txt и сообщений. Сначала — строки с ошибкой из ВСЕГО вывода
 * (сообщение Remotion/React стоит в начале, а не в хвосте), затем короткий хвост. Раньше брался только хвост: в него
 * попадал лишь минифицированный стек bundle.js без самого сообщения.
 */
export function errorExcerpt(output: string, max = 1800): string {
  // eslint-disable-next-line no-control-regex -- снятие ANSI-цветов из вывода Remotion
  const text = output.replace(/\x1b\[[0-9;]*m/g, '');
  const lines = text.split(/\r?\n/);
  const picked: string[] = []; const seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    if (!l || STACK_LINE.test(l) || !ERR_LINE.test(l)) continue;
    const key = l.slice(0, 160);
    if (seen.has(key)) continue;
    seen.add(key); picked.push(l.length > 400 ? `${l.slice(0, 400)}…` : l);
    if (picked.join('\n').length > max * 0.6) break;
  }
  if (/Minified React error #130/.test(text)) picked.unshift('подсказка: React #130 — элемент равен undefined: вероятно, импортирован несуществующий компонент @cf/kit');
  const head = picked.join('\n').slice(0, Math.floor(max * 0.65));
  const restMax = Math.max(200, max - head.length - 40);
  const tailText = text.trim().length > restMax ? `…${text.trim().slice(-restMax)}` : text.trim();
  return (head ? `${head}\n--- конец вывода ---\n${tailText}` : tailText).slice(0, max);
}

const tail = (s: string, n: number) => (s.length > n ? `…${s.slice(-n)}` : s).replace(/\s+$/g, '');

/** Содержательная причина: класс, код, сигнал, длительность, хвосты stderr/stdout. Без команды запуска. */
export function describeRun(r: ContainerRun, cls: FailClass = classifyFailure(`${r.stderr}\n${r.stdout}`, r), errorTxt?: string): string {
  return [
    `[${cls}] ${CLASS_RU[cls]}; код=${r.code ?? 'нет'}; сигнал=${r.signal ?? 'нет'}; ${r.timedOut ? 'по таймауту; ' : ''}длительность=${(r.durationMs / 1000).toFixed(1)} с`,
    errorTxt ? `error.txt: ${errorTxt.trim().slice(0, 700)}` : '',
    r.stderr.trim() ? `stderr: ${errorExcerpt(r.stderr, 800)}` : '',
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
