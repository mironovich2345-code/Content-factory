import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../src/config/env.js';

/**
 * Проверка отсутствия секретов в Git:
 *  1. сканирует все отслеживаемые и подготовленные к коммиту файлы;
 *  2. сканирует всю историю коммитов (git log -p);
 *  3. проверяет, что запрещённые файлы не отслеживаются.
 */

const RULES: Array<[string, RegExp]> = [
  ['Telegram bot token', /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/],
  ['OpenAI key', /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/],
  ['Tavily key', /\btvly-(?:dev-|prod-)?[A-Za-z0-9]{20,}\b/],
  ['Meta access token', /\bEAA[A-Za-z0-9]{40,}\b/],
  ['Yandex API key', /\bAQVN[A-Za-z0-9_-]{30,}\b/],
  ['Yandex IAM token', /\bt1\.[A-Za-z0-9_-]{50,}\b/],
  ['Google client secret', /\bGOCSPX-[A-Za-z0-9_-]{20,}\b/],
  ['Google refresh token', /\b1\/\/0[A-Za-z0-9_-]{30,}\b/],
  ['Google access token', /\bya29\.[A-Za-z0-9_-]{30,}\b/],
  ['Private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
];

const FORBIDDEN_FILES = [/^\.env$/, /^\.env\.(?!(?:[a-z]+\.)?example$)/, /^secrets\//, /client_secret.*\.json$/, /youtube-token\.json$/, /\.pem$/];

/** Строки-примеры, которые намеренно похожи на секреты (тестовые фикстуры). */
const ALLOW_MARKER = 'cf-allow-fake-secret';

function git(args: string[]): string {
  const r = spawnSync('git', args, { cwd: PROJECT_ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

const findings: string[] = [];
const files = new Set(
  [...git(['ls-files']).split('\n'), ...git(['diff', '--cached', '--name-only']).split('\n')].filter(Boolean),
);

for (const f of files) {
  if (FORBIDDEN_FILES.some((re) => re.test(f))) findings.push(`запрещённый файл в Git: ${f}`);
  let text: string;
  try {
    text = readFileSync(path.join(PROJECT_ROOT, f), 'utf8');
  } catch {
    continue;
  }
  text.split('\n').forEach((line, i) => {
    if (line.includes(ALLOW_MARKER)) return;
    for (const [name, re] of RULES) if (re.test(line)) findings.push(`${f}:${i + 1}: похоже на ${name}`);
  });
}

const history = git(['log', '-p', '--all', '--no-color']);
history.split('\n').forEach((line) => {
  if (!line.startsWith('+') || line.includes(ALLOW_MARKER)) return;
  for (const [name, re] of RULES) if (re.test(line)) findings.push(`история Git: строка похожа на ${name}`);
});

if (findings.length) {
  console.error('НАЙДЕНЫ ВОЗМОЖНЫЕ СЕКРЕТЫ:');
  for (const f of [...new Set(findings)]) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`Секреты не найдены: проверено файлов ${files.size} и вся история Git.`);
