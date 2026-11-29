import { randomInt } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isValidBotTokenFormat, type TgUpdate, type TgUser } from '../../adapters/telegram.js';
import { type CheckResult, type CheckStatus, STATUS_LABEL_RU } from '../../adapters/types.js';

const DOCTOR_LABEL_RU: Record<CheckStatus, string> = {
  ...STATUS_LABEL_RU,
  OK: 'в порядке',
  WARN: 'предупреждение',
};
import { runYouTubeAuth } from '../../adapters/youtube/authFlow.js';
import { readOAuthClientFile } from '../../adapters/youtube/oauthClient.js';
import { loadToken, tokenExpiryInfo } from '../../adapters/youtube/tokenStore.js';
import { type Env, parseEnv, PROJECT_ROOT, resolveProjectPath, SECRET_KEYS } from '../../config/env.js';
import { readEnvFile, writeEnvUpdates } from '../../config/envFile.js';
import { ChannelMismatchError } from '../../core/errors.js';
import { maskSecret, redact, registerSecret } from '../../core/redact.js';
import { buildContext } from '../context.js';
import { exitCodeFor, printResults } from '../output.js';
import { ask, askHidden, cleanPath, confirm, pickFileWindows } from '../prompt.js';
import { INTEGRATIONS, runCheck } from './check.js';
import { runDoctor } from './doctor.js';

/**
 * Мастер локальной настройки (запускается из setup.cmd → scripts/setup/setup.ps1).
 * Шаги 1–2 (проверка и установка Node.js, Python, FFmpeg, npm-пакетов, venv) выполняет PowerShell-скрипт.
 * Здесь — шаги 3–10. Секреты вводятся без отображения, пишутся только в .env, в отчёт не попадают.
 */

const ENV_FILE = path.join(PROJECT_ROOT, '.env');
const ENV_EXAMPLE = path.join(PROJECT_ROOT, '.env.example');

interface Field {
  key: string;
  label: string;
  secret: boolean;
  optional?: boolean;
  hint?: string;
  validate?: (v: string) => string | undefined;
}

export const FIELDS: Field[] = [
  {
    key: 'YANDEX_SPEECHKIT_API_KEY',
    label: 'API-ключ Yandex SpeechKit (сервисный аккаунт)',
    secret: true,
    validate: (v) => (v.length >= 20 && !/\s/.test(v) ? undefined : 'ключ слишком короткий или содержит пробелы'),
  },
  {
    key: 'YANDEX_FOLDER_ID',
    label: 'ID каталога Yandex Cloud (вида b1g…)',
    secret: false,
    validate: (v) => (/^[a-z0-9]{20}$/.test(v) ? undefined : 'ожидается 20 символов: латиница в нижнем регистре и цифры'),
  },
  {
    key: 'INSTAGRAM_ACCESS_TOKEN',
    label: 'Instagram System User Access Token',
    secret: true,
    validate: (v) => (v.length >= 50 && !/\s/.test(v) ? undefined : 'токен слишком короткий или содержит пробелы'),
  },
  {
    key: 'TELEGRAM_BOT_TOKEN',
    label: 'Токен Telegram-бота от @BotFather',
    secret: true,
    validate: (v) => (isValidBotTokenFormat(v) ? undefined : 'ожидается формат 123456789:AA…'),
  },
  {
    key: 'OPENAI_API_KEY',
    label: 'API-ключ OpenAI',
    secret: true,
    validate: (v) => (v.startsWith('sk-') ? undefined : 'ключ OpenAI обычно начинается с sk-'),
  },
  { key: 'OPENAI_MODEL', label: 'Модель OpenAI для сценариев (можно позже)', secret: false, optional: true },
  {
    key: 'TAVILY_API_KEY',
    label: 'API-ключ Tavily',
    secret: true,
    validate: (v) => (v.startsWith('tvly-') ? undefined : 'ключ Tavily обычно начинается с tvly-'),
  },
];

function step(n: number, title: string): void {
  console.log(`\n──────── Шаг ${n}. ${title} ────────`);
}

function currentEnv(): Env {
  return parseEnv({ ...process.env, ...readEnvFile(ENV_FILE) });
}

// ---------- шаг 3: .env ----------
function ensureEnvFile(): void {
  if (existsSync(ENV_FILE)) {
    console.log('Найден существующий .env. Значения меняются только после вашего подтверждения.');
    return;
  }
  copyFileSync(ENV_EXAMPLE, ENV_FILE);
  try {
    chmodSync(ENV_FILE, 0o600);
  } catch {
    /* Windows */
  }
  console.log('Создан .env из шаблона .env.example (файл исключён из Git).');
}

// ---------- шаг 4: ключи ----------
async function promptField(field: Field, current: Record<string, string>): Promise<string | undefined> {
  const existing = current[field.key]?.trim();
  console.log(`\n• ${field.label} (${field.key})`);
  if (existing) {
    console.log(`  Сейчас: ${field.secret ? maskSecret(existing) : existing}`);
    if (!(await confirm('  Заменить текущее значение?', false))) return undefined;
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    const value = field.secret
      ? await askHidden('  Введите значение')
      : await ask(`  Введите значение${field.optional ? ' (Enter — пропустить)' : ''}: `);
    if (!value) {
      console.log('  Пропущено — значение не изменено.');
      return undefined;
    }
    if (field.secret) registerSecret(value);
    const problem = field.validate?.(value);
    if (!problem) {
      console.log(field.secret ? `  Принято (${maskSecret(value)}).` : '  Принято.');
      return value;
    }
    console.log(`  Внимание: ${problem}.`);
    if (await confirm('  Сохранить всё равно?', false)) return value;
  }
  console.log('  Значение не изменено.');
  return undefined;
}

async function stepSecrets(): Promise<void> {
  const current = readEnvFile(ENV_FILE);
  const updates: Record<string, string> = {};
  for (const f of FIELDS) {
    const v = await promptField(f, current);
    if (v !== undefined) updates[f.key] = v;
  }
  if (Object.keys(updates).length) {
    writeEnvUpdates(ENV_FILE, updates);
    console.log(`\nСохранено в .env: ${Object.keys(updates).join(', ')}.`);
  } else console.log('\n.env не изменён.');
}

// ---------- шаг 5: OAuth JSON ----------
async function stepOAuthJson(env: Env): Promise<void> {
  const dest = resolveProjectPath(env.YOUTUBE_OAUTH_CLIENT_FILE);
  if (existsSync(dest)) {
    try {
      const c = readOAuthClientFile(dest);
      console.log(`OAuth JSON уже установлен (клиент Desktop …${c.clientId.slice(-20)}).`);
      if (!(await confirm('Заменить его другим файлом?', false))) return;
    } catch (e) {
      console.log(`Текущий OAuth JSON непригоден: ${(e as Error).message}`);
    }
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    console.log('Выберите OAuth JSON клиента «Content Factory YouTube» (тип Desktop app), скачанный из Google Cloud Console.');
    let file = pickFileWindows('Выберите OAuth JSON клиента Content Factory YouTube');
    if (!file) file = cleanPath(await ask('Путь к файлу (можно перетащить файл в окно; Enter — пропустить): '));
    if (!file) {
      console.log('Пропущено. YouTube останется не настроен.');
      return;
    }
    try {
      readOAuthClientFile(file);
      mkdirSync(path.dirname(dest), { recursive: true });
      copyFileSync(file, dest);
      try {
        chmodSync(dest, 0o600);
      } catch {
        /* Windows */
      }
      console.log(`Файл проверен и скопирован в ${path.relative(PROJECT_ROOT, dest)} (папка secrets исключена из Git).`);
      console.log('Рекомендация: удалите исходный файл из «Загрузок», чтобы не хранить копию секрета.');
      return;
    } catch (e) {
      console.log(`Файл не подходит: ${(e as Error).message}`);
    }
  }
}

// ---------- шаги 6–7: YouTube ----------
async function stepYouTube(env: Env): Promise<void> {
  if (!existsSync(resolveProjectPath(env.YOUTUBE_OAUTH_CLIENT_FILE))) {
    console.log('Нет OAuth JSON — шаг пропущен.');
    return;
  }
  const token = loadToken(resolveProjectPath(env.YOUTUBE_TOKEN_FILE));
  if (token && token.channelId === env.YOUTUBE_CHANNEL_ID) {
    const exp = tokenExpiryInfo(token);
    console.log(`Авторизация уже выполнена для канала ${token.channelId}: ${exp.message}`);
    if (!exp.renewSoon && !(await confirm('Пройти авторизацию заново?', false))) return;
  }
  console.log('Сейчас откроется браузер. Войдите тестовым пользователем; если Google предложит выбрать канал — выберите «Gena».');
  console.log('Предупреждение «Google hasn’t verified this app» ожидаемо для режима Testing: нажмите «Continue».');
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await runYouTubeAuth(env, { log: (m) => console.log(m) });
      console.log(`✔ Канал подтверждён: ${r.channelTitle ?? '?'} (${r.channelId}). Refresh token сохранён локально.`);
      console.log('  Режим Testing: авторизация действует 7 дней; doctor/check заранее предупредят о продлении.');
      return;
    } catch (e) {
      if (e instanceof ChannelMismatchError) {
        console.log(`✖ ${e.message}`);
        console.log('  Токен НЕ сохранён. При повторе выберите канал «Gena» (UCg2ZExnaILzh-tX7nOXObKw).');
      } else console.log(`✖ ${redact((e as Error).message)}`);
      if (attempt < 2 && !(await confirm('Повторить авторизацию?', true))) return;
    }
  }
}

// ---------- шаг 8: Telegram ID владельца ----------
/** Ищет отправителя сообщения с одноразовым кодом в личном чате (вынесено для тестов). */
export function findCodeSender(updates: TgUpdate[], code: string, notBeforeUnix: number): TgUser | undefined {
  for (const u of updates) {
    const m = u.message;
    if (!m?.from || m.from.is_bot) continue;
    if (m.chat.type !== 'private') continue;
    if (m.date < notBeforeUnix) continue;
    if ((m.text ?? '').trim().toUpperCase() === code) return m.from;
  }
  return undefined;
}

async function stepTelegram(env: Env): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) {
    console.log('Нет TELEGRAM_BOT_TOKEN — шаг пропущен.');
    return;
  }
  if (env.TELEGRAM_OWNER_ID) {
    console.log(`TELEGRAM_OWNER_ID уже задан: ${env.TELEGRAM_OWNER_ID}.`);
    if (!(await confirm('Определить заново?', false))) return;
  }
  const ctx = buildContext(env);
  const me = await ctx.telegram.getMe();
  const wh = await ctx.telegram.getWebhookInfo();
  if (wh.url) {
    console.log('У бота настроен webhook, поэтому getUpdates недоступен. Webhook не трогаю: это решение владельца.');
    return;
  }
  if (wh.pending_update_count > 90) {
    console.log('У бота много непрочитанных обновлений; новое сообщение может не попасть в выборку. Попробуем.');
  }
  const code = `CF-${randomInt(100000, 1000000)}`;
  const started = Math.floor(Date.now() / 1000) - 5;
  console.log(`\nОткройте личный чат с ботом: https://t.me/${me.username}`);
  console.log(`Отправьте боту ровно этот код: ${code}`);
  console.log('Бот ничего не отвечает и никому не пишет. Жду сообщение до 3 минут…');
  const deadline = Date.now() + 180_000;
  let sender: TgUser | undefined;
  while (!sender && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000));
    try {
      sender = findCodeSender(await ctx.telegram.getRecentUpdates(), code, started);
    } catch (e) {
      console.log(`  getUpdates: ${redact((e as Error).message)}`);
    }
  }
  if (!sender) {
    console.log('Код не получен. Шаг можно повторить позже: npm run setup');
    return;
  }
  console.log(`\nКод прислал: ${sender.first_name}${sender.username ? ` (@${sender.username})` : ''}, Telegram ID ${sender.id}.`);
  if (!(await confirm('Это вы? Добавить этот ID в allowlist владельца?', false))) {
    console.log('ID не сохранён.');
    return;
  }
  writeEnvUpdates(ENV_FILE, { TELEGRAM_OWNER_ID: String(sender.id) });
  console.log('✔ TELEGRAM_OWNER_ID сохранён. Управлять ботом сможет только этот ID.');
}

// ---------- шаг 10: обезличенный отчёт ----------
export function anonymize(text: string): string {
  const roots = [PROJECT_ROOT, PROJECT_ROOT.replace(/\\/g, '/'), PROJECT_ROOT.replace(/\//g, '\\')];
  let out = redact(text);
  for (const r of roots) out = out.split(r).join('<папка проекта>');
  return out
    .replace(/UC[A-Za-z0-9_-]{22}/g, 'UC***')
    .replace(/(^|[\s(])@[A-Za-z][A-Za-z0-9_.]{2,}/g, '$1@***')
    .replace(/\b\d{5,}\b/g, (m) => `***${m.slice(-2)}`)
    .replace(/[A-Za-z]:\\Users\\[^\\\s]+/gi, 'C:\\Users\\***')
    .replace(/\/(home|Users)\/[^/\s]+/g, '/$1/***');
}

export function buildSetupReport(input: {
  at: Date;
  env: Env;
  doctor: CheckResult[];
  checks: CheckResult[];
}): string {
  const row = (r: CheckResult, labels: Record<string, string> = STATUS_LABEL_RU) =>
    `| ${r.integration} | ${labels[r.status]} | ${r.mode === 'real' ? 'реальный запрос' : 'без сети'} | ${anonymize(r.summary).replace(/\|/g, '/')} |`;
  const keys = [...SECRET_KEYS, 'YANDEX_FOLDER_ID', 'TELEGRAM_OWNER_ID', 'OPENAI_MODEL'] as const;
  const envRows = keys.map((k) => `| ${k} | ${input.env[k as keyof Env] ? 'задан' : 'не задан'} |`);
  return [
    '# Отчёт мастера настройки AI CONTENT FACTORY (обезличенный)',
    '',
    `Дата: ${input.at.toISOString()}  `,
    `ОС: ${os.platform()} ${os.release()}, Node.js ${process.versions.node}`,
    '',
    'Отчёт не содержит ключей, токенов, путей профиля и персональных идентификаторов. Его можно переслать разработчику.',
    '',
    '## Интеграции (бесплатные проверки)',
    '',
    '| Интеграция | Статус | Режим | Кратко |',
    '|---|---|---|---|',
    ...input.checks.map((r) => row(r)),
    '',
    '«Требуется платный тест» означает, что у сервиса нет бесплатного проверочного запроса: подключение не подтверждено.',
    '',
    '## Окружение',
    '',
    '| Проверка | Статус | Режим | Кратко |',
    '|---|---|---|---|',
    ...input.doctor.map((r) => row(r, DOCTOR_LABEL_RU)),
    '',
    '## Переменные (только факт наличия)',
    '',
    '| Переменная | Значение |',
    '|---|---|',
    ...envRows,
    '',
    `Публикация: PUBLISHING_ENABLED=${input.env.PUBLISHING_ENABLED}; платные операции: PAID_OPERATIONS_ALLOWED=${input.env.PAID_OPERATIONS_ALLOWED}.`,
    '',
  ].join('\n');
}

export async function runSetupWizard(): Promise<number> {
  console.log('AI CONTENT FACTORY — мастер настройки (этап CF-01).');
  console.log('Ключи вводятся без отображения и сохраняются только в локальный файл .env. Платных запросов и публикаций нет.');

  step(3, 'Локальное окружение (.env)');
  ensureEnvFile();

  step(4, 'Ключи доступа');
  await stepSecrets();

  step(5, 'OAuth JSON для YouTube');
  await stepOAuthJson(currentEnv());

  step(6, 'Авторизация YouTube и проверка канала (шаги 6–7)');
  await stepYouTube(currentEnv());

  step(8, 'Telegram ID владельца');
  try {
    await stepTelegram(currentEnv());
  } catch (e) {
    console.log(`Не удалось: ${redact((e as Error).message)}`);
  }

  step(9, 'Бесплатные проверки интеграций');
  const env = currentEnv();
  for (const k of SECRET_KEYS) registerSecret(env[k]);
  const checks = await runCheck(buildContext(env), INTEGRATIONS.filter((i) => i !== 'remotion'));
  printResults('Проверки (только бесплатные запросы)', checks);

  step(10, 'Обезличенный отчёт');
  const doctor = await runDoctor(env);
  const dir = path.join(resolveProjectPath(env.CF_DATA_DIR), 'reports');
  mkdirSync(dir, { recursive: true });
  const at = new Date();
  const file = path.join(dir, `setup-report-${at.toISOString().replace(/[:.]/g, '-').slice(0, 19)}.md`);
  writeFileSync(file, buildSetupReport({ at, env, doctor, checks }), 'utf8');
  console.log(`Отчёт сохранён: ${path.relative(PROJECT_ROOT, file)}`);
  console.log('Его можно переслать разработчику: ключей и персональных ID в нём нет.');
  return exitCodeFor(checks);
}
