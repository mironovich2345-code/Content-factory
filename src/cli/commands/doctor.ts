import { spawnSync } from 'node:child_process';
import { accessSync, constants, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { type CheckResult, result } from '../../adapters/types.js';
import { PythonSdkTransport } from '../../adapters/speechkit/pythonTransport.js';
import { isValidBotTokenFormat } from '../../adapters/telegram.js';
import { isValidChannelId } from '../../adapters/youtube/channelGuard.js';
import { resolveOAuthClient } from '../../adapters/youtube/oauthClient.js';
import { loadToken, tokenExpiryInfo, tokenStoreOptions } from '../../adapters/youtube/tokenStore.js';
import { type Env, loadDotenvOnce, PROJECT_ROOT, resolveProjectPath } from '../../config/env.js';
import { Ledger } from '../../core/ledger.js';
import { maskSecret } from '../../core/redact.js';
import { CURRENT_STAGE, STAGES_ALLOWING_PUBLISHING } from '../../core/publishing.js';

/** doctor: проверка готовности окружения БЕЗ сетевых запросов и расходов. */

const require = createRequire(import.meta.url);

function pkgVersion(name: string): string | undefined {
  try {
    return (require(`${name}/package.json`) as { version: string }).version;
  } catch {
    return undefined;
  }
}

function binVersion(bin: string, args = ['-version']): string | undefined {
  const r = spawnSync(bin, args, { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  if (r.status !== 0 || !r.stdout) return undefined;
  return r.stdout.split('\n')[0]?.trim();
}

function gitIgnored(rel: string): boolean | undefined {
  const r = spawnSync('git', ['check-ignore', '-q', rel], { cwd: PROJECT_ROOT, windowsHide: true });
  if (r.error) return undefined;
  return r.status === 0;
}

function insideGitRepo(): boolean {
  const r = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: PROJECT_ROOT, windowsHide: true, encoding: 'utf8' });
  return !r.error && r.status === 0 && r.stdout.trim() === 'true';
}

function gitTracked(rel: string): boolean {
  const r = spawnSync('git', ['ls-files', '--error-unmatch', rel], { cwd: PROJECT_ROOT, windowsHide: true, stdio: 'ignore' });
  return r.status === 0;
}

export async function runDoctor(env: Env): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const dot = loadDotenvOnce();

  // --- Среда выполнения ---
  const [maj = 0, min = 0] = process.versions.node.split('.').map(Number);
  out.push(
    result('Node.js', maj > 20 || (maj === 20 && min >= 11) ? 'OK' : 'FAIL', 'offline', `v${process.versions.node} (нужно ≥ 20.11)`),
  );

  const deps = ['remotion', '@remotion/renderer', '@remotion/cli', 'react', 'google-auth-library', 'zod'];
  const missingDeps = deps.filter((d) => !pkgVersion(d));
  out.push(
    result(
      'npm-зависимости',
      missingDeps.length ? 'FAIL' : 'OK',
      'offline',
      missingDeps.length ? `не установлены: ${missingDeps.join(', ')} — выполните npm install` : 'установлены',
      deps.filter((d) => pkgVersion(d)).map((d) => `${d}@${pkgVersion(d)}`),
    ),
  );

  const ff = binVersion('ffmpeg');
  const ffp = binVersion('ffprobe');
  out.push(
    result('FFmpeg', ff && ffp ? 'OK' : 'FAIL', 'offline', ff ? ff : 'ffmpeg не найден в PATH', [ffp ? ffp : 'ffprobe не найден в PATH']),
  );

  const remotionVer = pkgVersion('remotion');
  const rendererVer = pkgVersion('@remotion/renderer');
  out.push(
    result(
      'Remotion',
      remotionVer && remotionVer === rendererVer ? 'OK' : 'FAIL',
      'offline',
      remotionVer ? `remotion@${remotionVer}, renderer@${rendererVer ?? '—'}` : 'не установлен',
      ['полная проверка рендера: npm run remotion:smoke'],
    ),
  );

  const st = await new PythonSdkTransport({ pythonBin: env.PYTHON_BIN }).selftest();
  out.push(
    result(
      'Python + yandex-ai-studio-sdk',
      st.ok ? 'OK' : 'FAIL',
      'offline',
      st.ok ? `Python ${st.python}, SDK ${st.sdkVersion}` : `недоступно: ${st.error ?? 'нет ответа'}`,
      st.ok ? undefined : ['установка: см. README, раздел «Python и SDK SpeechKit»'],
    ),
  );

  // --- Файлы и Git-гигиена ---
  const envFileRel = '.env';
  const hygiene: string[] = [];
  let hygieneStatus: CheckResult['status'] = 'OK';
  if (!insideGitRepo()) {
    out.push(
      result('Git-гигиена секретов', 'OK', 'offline', 'папка не является Git-репозиторием (например, скачана ZIP-архивом) — коммит секретов невозможен', [
        'если позже инициализируете Git, .gitignore уже исключает .env, secrets/, data/, out/',
      ]),
    );
  } else if (gitTracked(envFileRel)) {
    hygieneStatus = 'FAIL';
    hygiene.push('.env отслеживается Git — немедленно удалите из индекса (git rm --cached .env) и смените ключи!');
  }
  if (insideGitRepo()) {
    for (const rel of ['.env', 'secrets/youtube-token.json', 'secrets/youtube-oauth-client.json', 'data/ledger/operations.jsonl', 'out/video.mp4']) {
      const ig = gitIgnored(rel);
      if (ig === false) {
        hygieneStatus = 'FAIL';
        hygiene.push(`${rel} НЕ игнорируется Git`);
      }
    }
    if (!hygiene.length) hygiene.push('.env, secrets/, data/, out/ исключены из Git');
    out.push(result('Git-гигиена секретов', hygieneStatus, 'offline', hygieneStatus === 'OK' ? 'в порядке' : 'есть проблемы', hygiene));
  }

  out.push(
    env.IS_RAILWAY
      ? result('Переменные', 'OK', 'offline', 'берутся из Railway Variables (.env на сервере не используется)')
      : result('.env', dot.loaded ? 'OK' : 'WARN', 'offline', dot.loaded ? `загружен (${path.relative(PROJECT_ROOT, dot.file)})` : 'файл .env не найден — скопируйте .env.example в .env'),
  );

  const dataDir = resolveProjectPath(env.CF_DATA_DIR);
  try {
    mkdirSync(dataDir, { recursive: true });
    accessSync(dataDir, constants.W_OK);
    const volumeIssue = env.IS_RAILWAY && !env.DATA_ON_VOLUME;
    out.push(
      result(
        'Каталог данных',
        volumeIssue ? 'WARN' : 'OK',
        'offline',
        `${path.relative(PROJECT_ROOT, dataDir) || dataDir} доступен для записи${env.IS_RAILWAY ? `; Railway Volume: ${env.DATA_ON_VOLUME ? 'да' : 'НЕТ — платные операции заблокированы'}` : ''}`,
      ),
    );
  } catch (e) {
    out.push(result('Каталог данных', 'FAIL', 'offline', (e as Error).message));
  }

  // --- Секреты и параметры (только наличие/формат) ---
  const secretLine = (k: keyof Env) => `${k}: ${maskSecret(env[k] as string | undefined)}`;

  const yMissing = !env.YANDEX_SPEECHKIT_API_KEY || !env.YANDEX_FOLDER_ID;
  out.push(
    result('Yandex SpeechKit (конфиг)', yMissing ? 'NOT_CONFIGURED' : 'OK', 'offline', yMissing ? 'ключи не заданы' : 'ключи заданы (не проверены)', [
      secretLine('YANDEX_SPEECHKIT_API_KEY'),
      `YANDEX_FOLDER_ID: ${env.YANDEX_FOLDER_ID ? 'задан' : 'не задан'}`,
      `голос ${env.YANDEX_TTS_VOICE}/${env.YANDEX_TTS_ROLE}, тариф: ${env.YANDEX_TTS_PRICE_RUB_PER_UNIT} ₽ за блок до ${env.YANDEX_TTS_UNIT_CHARS} симв. в каждом запросе`,
      'проверка ключа возможна только платным тестом (1 запрос = 0,25 ₽)',
    ]),
  );

  out.push(
    result(
      'Instagram (конфиг)',
      env.INSTAGRAM_ACCESS_TOKEN ? 'OK' : 'NOT_CONFIGURED',
      'offline',
      env.INSTAGRAM_ACCESS_TOKEN ? 'токен задан (не проверен)' : 'токен не задан',
      [secretLine('INSTAGRAM_ACCESS_TOKEN'), `INSTAGRAM_ACCOUNT_ID: ${env.INSTAGRAM_ACCOUNT_ID}`, `META_GRAPH_API_VERSION: ${env.META_GRAPH_API_VERSION}`],
    ),
  );

  const tgDetails = [secretLine('TELEGRAM_BOT_TOKEN'), `TELEGRAM_OWNER_ID: ${env.TELEGRAM_OWNER_ID ?? 'не задан'}`];
  let tgStatus: CheckResult['status'] = 'OK';
  if (!env.TELEGRAM_BOT_TOKEN) tgStatus = 'NOT_CONFIGURED';
  else if (!isValidBotTokenFormat(env.TELEGRAM_BOT_TOKEN)) tgStatus = 'FAIL';
  else if (!env.TELEGRAM_OWNER_ID) tgStatus = 'WARN';
  out.push(result('Telegram (конфиг)', tgStatus, 'offline', tgStatus === 'FAIL' ? 'неверный формат токена' : tgStatus === 'WARN' ? 'нет TELEGRAM_OWNER_ID' : tgStatus === 'OK' ? 'задан (не проверен)' : 'токен не задан', tgDetails));

  out.push(
    result('OpenAI (конфиг)', env.OPENAI_API_KEY ? 'OK' : 'NOT_CONFIGURED', 'offline', env.OPENAI_API_KEY ? 'ключ задан (не проверен)' : 'ключ не задан', [
      secretLine('OPENAI_API_KEY'),
      `OPENAI_MODEL: ${env.OPENAI_MODEL ?? 'не задан'}`,
      `тарифы: in ${env.OPENAI_PRICE_INPUT_USD_PER_1M ?? '—'} / out ${env.OPENAI_PRICE_OUTPUT_USD_PER_1M ?? '—'} $/1M токенов`,
    ]),
  );
  out.push(
    result('Tavily (конфиг)', env.TAVILY_API_KEY ? 'OK' : 'NOT_CONFIGURED', 'offline', env.TAVILY_API_KEY ? 'ключ задан (не проверен)' : 'ключ не задан', [
      secretLine('TAVILY_API_KEY'),
      `тариф: ${env.TAVILY_PRICE_USD_PER_CREDIT ?? '—'} $/кредит`,
    ]),
  );

  // YouTube
  const ytDetails: string[] = [`YOUTUBE_CHANNEL_ID: ${env.YOUTUBE_CHANNEL_ID}`];
  let ytStatus: CheckResult['status'] = 'OK';
  let ytSummary = 'OAuth JSON и токен на месте (не проверены)';
  if (!isValidChannelId(env.YOUTUBE_CHANNEL_ID)) {
    ytStatus = 'FAIL';
    ytSummary = 'неверный формат YOUTUBE_CHANNEL_ID';
  } else {
    try {
      const c = resolveOAuthClient(env, resolveProjectPath);
      ytDetails.push(`OAuth-клиент ${c.mode === 'web' ? 'Web application' : 'Desktop'}: …${c.clientId.slice(-24)}`);
      const tok = loadToken(resolveProjectPath(env.YOUTUBE_TOKEN_FILE), tokenStoreOptions(env));
      if (!tok) {
        ytStatus = 'NOT_CONFIGURED';
        ytSummary = env.IS_RAILWAY ? 'нет refresh token — выполните cf youtube:web-link' : 'нет refresh token — выполните npm run youtube:auth';
      } else {
        const exp = tokenExpiryInfo(tok);
        ytDetails.push(`токен для канала ${tok.channelId}`, exp.message);
        if (tok.channelId !== env.YOUTUBE_CHANNEL_ID) {
          ytStatus = 'FAIL';
          ytSummary = 'токен выпущен для другого канала — запись запрещена';
        } else if (exp.expired) {
          ytStatus = 'FAIL';
          ytSummary = exp.message;
        } else if (exp.renewSoon) {
          ytStatus = 'WARN';
          ytSummary = exp.message;
        }
      }
    } catch (e) {
      ytStatus = (e as { code?: string }).code === 'MISSING_CONFIG' ? 'NOT_CONFIGURED' : 'FAIL';
      ytSummary = (e as Error).message;
    }
  }
  out.push(result('YouTube (конфиг)', ytStatus, 'offline', ytSummary, ytDetails));

  // --- Политики ---
  const pubFlags = {
    PUBLISHING_ENABLED: env.PUBLISHING_ENABLED,
    INSTAGRAM_PUBLISH_ENABLED: env.INSTAGRAM_PUBLISH_ENABLED,
    YOUTUBE_UPLOAD_ENABLED: env.YOUTUBE_UPLOAD_ENABLED,
    TELEGRAM_SEND_ENABLED: env.TELEGRAM_SEND_ENABLED,
  };
  const anyOn = Object.values(pubFlags).some(Boolean);
  out.push(
    result(
      'Публикация',
      anyOn ? 'WARN' : 'OK',
      'offline',
      `этап ${CURRENT_STAGE}: публикация в коде ${STAGES_ALLOWING_PUBLISHING.includes(CURRENT_STAGE) ? 'разрешена' : 'ЗАПРЕЩЕНА'}`,
      Object.entries(pubFlags).map(([k, v]) => `${k}=${v}`),
    ),
  );

  const ledger = Ledger.inDataDir(dataDir);
  const s = ledger.summary();
  out.push(
    result('Бюджет', env.PAID_OPERATIONS_ALLOWED ? 'WARN' : 'OK', 'offline', `платные операции ${env.PAID_OPERATIONS_ALLOWED ? 'РАЗРЕШЕНЫ (только с --allow-paid)' : 'запрещены'}`, [
      `лимиты: операция ${env.BUDGET_PER_OPERATION_RUB} ₽, день ${env.BUDGET_DAILY_RUB} ₽, месяц ${env.BUDGET_MONTHLY_RUB} ₽`,
      `потрачено и зарезервировано: сегодня ${s.today.toFixed(2)} ₽, месяц ${s.month.toFixed(2)} ₽, всего ${s.total.toFixed(2)} ₽`,
      `требуют сверки: ${ledger.needsReconciliation().length}; аварийный стоп: ${ledger.breakerState().tripped ? 'АКТИВЕН' : 'нет'}`,
      `курс USD/RUB: ${env.USD_RUB_RATE ?? 'НЕ ЗАДАН'}`,
    ]),
  );

  return out;
}
