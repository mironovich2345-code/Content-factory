import { CfError, HttpError, TimeoutError } from '../core/errors.js';
import { redact } from '../core/redact.js';
import { type CheckResult, type CheckStatus } from './types.js';

/**
 * Коды ошибок и рекомендации для результатов проверок.
 * Сообщения проходят через redact: секреты в них не попадают.
 */

export type DiagnosticCode =
  | 'OK'
  | 'CONFIG_MISSING'
  | 'CONFIG_INVALID'
  | 'AUTH_REJECTED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'PROVIDER_ERROR'
  | 'NETWORK'
  | 'TIMEOUT'
  | 'CHANNEL_MISMATCH'
  | 'ACCOUNT_MISMATCH'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_STORAGE'
  | 'MODEL_NOT_PERMITTED'
  | 'PAID_TEST_REQUIRED'
  | 'DEPENDENCY_MISSING'
  | 'RENDER_FAILED'
  | 'UNVERIFIED'
  | 'WARNING'
  | 'UNKNOWN';

const VARS: Record<string, string> = {
  telegram: 'TELEGRAM_BOT_TOKEN (и TELEGRAM_OWNER_ID)',
  instagram: 'INSTAGRAM_ACCESS_TOKEN',
  youtube: 'YOUTUBE_OAUTH_CLIENT_ID, YOUTUBE_OAUTH_CLIENT_SECRET, TOKEN_ENCRYPTION_KEY, затем авторизация /oauth/youtube',
  'youtube-analytics': 'авторизацию YouTube (см. youtube)',
  openai: 'OPENAI_API_KEY (и OPENAI_MODEL)',
  tavily: 'TAVILY_API_KEY',
  speechkit: 'YANDEX_SPEECHKIT_API_KEY и YANDEX_FOLDER_ID',
};

const AUTH_HINT: Record<string, string> = {
  telegram: 'Токен бота отклонён: проверьте TELEGRAM_BOT_TOKEN или выпустите новый в @BotFather (/token).',
  instagram: 'Токен отклонён: проверьте INSTAGRAM_ACCESS_TOKEN (System User в Meta Business Settings). Настройки Growth Club не меняйте.',
  youtube: 'Авторизация отклонена: выполните авторизацию владельца заново (/oauth/youtube).',
  'youtube-analytics': 'Авторизация отклонена: выполните авторизацию владельца заново (/oauth/youtube).',
  openai: 'Ключ отклонён: проверьте OPENAI_API_KEY в Railway Variables или создайте новый ключ.',
  tavily: 'Ключ отклонён: проверьте TAVILY_API_KEY.',
  speechkit: 'Ключ отклонён: проверьте YANDEX_SPEECHKIT_API_KEY и роль сервисного аккаунта (ai.speechkit-tts.user) в каталоге YANDEX_FOLDER_ID.',
};

export function diagnoseError(integration: string, e: unknown): { code: DiagnosticCode; message: string; recommendation: string } {
  const message = redact(String((e as Error)?.message ?? e));
  if (e instanceof TimeoutError) return { code: 'TIMEOUT', message, recommendation: 'Сервис не ответил вовремя: повторите позже; при повторении проверьте исходящую сеть Railway.' };
  if (e instanceof HttpError) {
    const body = e.bodySnippet ?? '';
    if (e.status === undefined) return { code: 'NETWORK', message, recommendation: 'Нет соединения с API: проверьте исходящий доступ и DNS контейнера.' };
    if (e.status === 401 || /"code"\s*:\s*190/.test(body)) {
      return { code: 'AUTH_REJECTED', message, recommendation: AUTH_HINT[integration] ?? 'Ключ отклонён: проверьте значение в Railway Variables.' };
    }
    if (e.status === 403) return { code: 'FORBIDDEN', message, recommendation: 'Нет прав: проверьте разрешения/области доступа ключа или включённость API в проекте.' };
    if (e.status === 404) return { code: 'NOT_FOUND', message, recommendation: 'Ресурс не найден: проверьте ID (аккаунт, канал, каталог) и версию API.' };
    if (e.status === 429) return { code: 'RATE_LIMITED', message, recommendation: 'Превышен лимит запросов API: повторите позже.' };
    if (e.status >= 500) return { code: 'PROVIDER_ERROR', message, recommendation: 'Ошибка на стороне провайдера: повторите позже.' };
    return { code: 'CONFIG_INVALID', message, recommendation: 'Запрос отклонён: проверьте параметры и значения переменных.' };
  }
  if (e instanceof CfError) {
    const map: Record<string, [DiagnosticCode, string]> = {
      MISSING_CONFIG: ['CONFIG_MISSING', `Задайте в Railway Variables: ${VARS[integration] ?? 'нужные переменные'}.`],
      CHANNEL_MISMATCH: ['CHANNEL_MISMATCH', 'Авторизован не тот канал: повторите авторизацию и выберите канал «Gena» (UCg2ZExnaILzh-tX7nOXObKw).'],
      YOUTUBE_INVALID_GRANT: ['TOKEN_EXPIRED', 'Авторизация YouTube истекла (Testing: 7 дней): повторите авторизацию владельца.'],
      YOUTUBE_TOKEN_REFRESH: ['AUTH_REJECTED', 'Не удалось обновить токен: проверьте YOUTUBE_OAUTH_CLIENT_ID/SECRET и повторите авторизацию.'],
      NO_ENCRYPTION_KEY: ['TOKEN_STORAGE', 'Задайте TOKEN_ENCRYPTION_KEY (openssl rand -base64 32) и повторите авторизацию.'],
      BAD_ENCRYPTION_KEY: ['TOKEN_STORAGE', 'TOKEN_ENCRYPTION_KEY должен быть 32 байта в base64.'],
      DECRYPT_FAILED: ['TOKEN_STORAGE', 'Файл токена не расшифровывается: ключ изменился — повторите авторизацию YouTube.'],
      TOKEN_NOT_ENCRYPTED: ['TOKEN_STORAGE', 'Удалите незашифрованный файл токена с тома и повторите авторизацию.'],
      OAUTH_JSON_WRONG_TYPE: ['CONFIG_INVALID', 'Нужен OAuth-клиент правильного типа (на сервере — Web application, локально — Desktop app).'],
      OAUTH_JSON_INVALID: ['CONFIG_INVALID', 'OAuth JSON повреждён: скачайте заново.'],
      TTS_INVALID_VOICE: ['CONFIG_INVALID', 'Задайте совместимые параметры: YANDEX_TTS_MODEL=livetts, YANDEX_TTS_VOICE=vasily, YANDEX_TTS_ROLE=sales, YANDEX_TTS_SPEED=1.'],
      SPEECHKIT_ERROR: ['PROVIDER_ERROR', 'Ошибка SpeechKit: проверьте ключ, каталог и роль сервисного аккаунта.'],
      PYTHON_SPAWN: ['DEPENDENCY_MISSING', 'Python/SDK недоступен в контейнере: пересоберите образ.'],
      FFMPEG_MISSING: ['DEPENDENCY_MISSING', 'FFmpeg не найден: пересоберите образ.'],
    };
    if (e.code === 'SPEECHKIT_ERROR' && /Feature permission denied|model=/i.test(message)) {
      return {
        code: 'MODEL_NOT_PERMITTED',
        message,
        recommendation:
          'Нет доступа к модели/голосу. Проверьте YANDEX_TTS_MODEL=livetts (голос vasily, амплуа sales) и доступ сервисного аккаунта и каталога к LiveTTS. Автоматической подмены голоса нет.',
      };
    }
    const m = map[e.code];
    if (m) {
      const code = m[0] === 'PROVIDER_ERROR' && /UNAUTHENTICATED|PERMISSION_DENIED/.test(message) ? 'AUTH_REJECTED' : m[0];
      return { code, message, recommendation: code === 'AUTH_REJECTED' && AUTH_HINT[integration] ? AUTH_HINT[integration]! : m[1] };
    }
  }
  return { code: 'UNKNOWN', message, recommendation: 'Неизвестная ошибка: см. сообщение; повторите проверку.' };
}

export function errorResult(name: string, integration: string, e: unknown, details?: string[]): CheckResult {
  const d = diagnoseError(integration, e);
  const status: CheckStatus = d.code === 'CONFIG_MISSING' ? 'NOT_CONFIGURED' : 'FAIL';
  return { integration: name, key: integration, status, mode: d.code === 'CONFIG_MISSING' ? 'offline' : 'real', summary: d.message, details, code: d.code, recommendation: d.recommendation };
}

/** Дополняет результат кодом и рекомендацией по статусу, если их нет. */
export function enrich(key: string, r: CheckResult): CheckResult {
  if (r.code && r.recommendation) return { ...r, key };
  const byStatus: Record<CheckStatus, [DiagnosticCode, string]> = {
    OK: ['OK', 'Действий не требуется.'],
    WARN: ['WARNING', 'Подключено; см. предупреждения в деталях.'],
    FAIL: ['UNKNOWN', 'См. сообщение об ошибке.'],
    NOT_CONFIGURED: ['CONFIG_MISSING', `Задайте в Railway Variables: ${VARS[key] ?? 'нужные переменные'}.`],
    NOT_VERIFIED: ['UNVERIFIED', 'Бесплатной проверки нет или она недоступна; подключение не подтверждено.'],
    PAID_TEST_REQUIRED: ['PAID_TEST_REQUIRED', 'Бесплатного проверочного запроса нет. Платный тест (≤ 0,25 ₽) — только по решению владельца: npm run cf -- speechkit:paid-test --confirm'],
  };
  const [code, rec] = byStatus[r.status];
  return { ...r, key, code: r.code ?? code, recommendation: r.recommendation ?? rec };
}
