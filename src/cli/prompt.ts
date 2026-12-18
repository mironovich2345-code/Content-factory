import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

/**
 * Ввод в консоли для мастера настройки.
 * Секреты вводятся в «сыром» режиме терминала без эха: значение не отображается,
 * не попадает в историю PowerShell/readline и в логи.
 */

export async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/** Да/нет. Пустой ответ = defaultYes. Принимает y/yes/д/да и n/no/н/нет. */
export async function confirm(question: string, defaultYes = false): Promise<boolean> {
  for (;;) {
    const a = (await ask(`${question} ${defaultYes ? '[Д/н]' : '[д/Н]'}: `)).toLowerCase();
    if (!a) return defaultYes;
    if (['y', 'yes', 'д', 'да'].includes(a)) return true;
    if (['n', 'no', 'н', 'нет'].includes(a)) return false;
    console.log('  Ответьте «д» (да) или «н» (нет).');
  }
}

export interface HiddenInputState {
  value: string;
  done: boolean;
  cancelled: boolean;
}

/**
 * Обработка порции ввода в режиме без эха (вынесено отдельно для тестов).
 * Enter — завершить, Backspace — удалить символ, Ctrl+C — отмена, Ctrl+U — очистить.
 * Остальные управляющие символы игнорируются. Вставка из буфера приходит одной порцией.
 */
export function applyHiddenInput(state: HiddenInputState, chunk: string): HiddenInputState {
  let { value } = state;
  for (const ch of chunk) {
    if (ch === '\r' || ch === '\n') return { value, done: true, cancelled: false };
    if (ch === '\u0003') return { value: '', done: true, cancelled: true };
    if (ch === '\u0015') value = '';
    else if (ch === '\u007f' || ch === '\b') value = [...value].slice(0, -1).join('');
    else if (ch >= ' ' && ch !== '\u007f') value += ch;
  }
  return { value, done: false, cancelled: false };
}

export function askHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    return Promise.reject(new Error('скрытый ввод возможен только в интерактивной консоли (PowerShell / Windows Terminal)'));
  }
  process.stdout.write(`${question} (ввод не отображается; вставка — правый клик или Ctrl+V, затем Enter): `);
  return new Promise((resolve, reject) => {
    let state: HiddenInputState = { value: '', done: false, cancelled: false };
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (chunk: string) => {
      state = applyHiddenInput(state, chunk);
      if (!state.done) return;
      stdin.removeListener('data', onData);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      process.stdout.write('\n');
      if (state.cancelled) reject(new Error('ввод отменён (Ctrl+C)'));
      else resolve(state.value.trim());
    };
    stdin.on('data', onData);
  });
}

/** Стандартный диалог выбора файла Windows. На других ОС — undefined (путь вводится вручную). */
export function pickFileWindows(title: string): string | undefined {
  if (process.platform !== 'win32') return undefined;
  const script = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$d = New-Object System.Windows.Forms.OpenFileDialog',
    `$d.Title = '${title.replace(/'/g, "''")}'`,
    "$d.Filter = 'OAuth JSON (*.json)|*.json|Все файлы (*.*)|*.*'",
    "$d.InitialDirectory = Join-Path ([Environment]::GetFolderPath('UserProfile')) 'Downloads'",
    "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.FileName) }",
  ].join('; ');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', encoded], { encoding: 'utf8', windowsHide: false });
  const out = r.stdout?.trim();
  return out ? out : undefined;
}

/** Нормализация вручную введённого пути: убирает кавычки, которые добавляет «Копировать как путь». */
export function cleanPath(input: string): string {
  return input.trim().replace(/^["']|["']$/g, '').trim();
}
