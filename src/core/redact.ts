/**
 * Маскирование секретов в строках перед выводом в консоль, логи и отчёты.
 */

const PATTERNS: Array<[RegExp, string]> = [
  // Telegram bot token: 123456789:AA...
  [/\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g, '[REDACTED_TELEGRAM_TOKEN]'],
  // OpenAI keys
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_OPENAI_KEY]'],
  // Tavily keys
  [/\btvly-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_TAVILY_KEY]'],
  // Meta access tokens (EAA...)
  [/\bEAA[A-Za-z0-9]{20,}\b/g, '[REDACTED_META_TOKEN]'],
  // Yandex Cloud API keys (AQVN...) and IAM tokens (t1.)
  [/\bAQVN[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_YANDEX_KEY]'],
  [/\bt1\.[A-Za-z0-9_.-]{20,}\b/g, '[REDACTED_YANDEX_IAM]'],
  // Google OAuth client secret / tokens
  [/\bGOCSPX-[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_GOOGLE_CLIENT_SECRET]'],
  [/\bya29\.[A-Za-z0-9_.-]{20,}\b/g, '[REDACTED_GOOGLE_ACCESS_TOKEN]'],
  [/\b1\/\/[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_GOOGLE_REFRESH_TOKEN]'],
  // query-параметры с токенами
  [/([?&](?:access_token|token|key|api_key|client_secret|code)=)[^&\s"]+/gi, '$1[REDACTED]'],
  // Authorization-заголовки
  [/((?:Bearer|Api-Key|Bot)\s+)[A-Za-z0-9._:-]{8,}/g, '$1[REDACTED]'],
];

const extraSecrets = new Set<string>();

/** Регистрирует конкретные значения секретов, загруженные из окружения. */
export function registerSecret(value: string | undefined): void {
  if (value && value.length >= 6) extraSecrets.add(value);
}

export function redact(input: string): string {
  let out = input;
  for (const secret of extraSecrets) {
    out = out.split(secret).join('[REDACTED]');
  }
  for (const [re, repl] of PATTERNS) out = out.replace(re, repl);
  return out;
}

/** Маска для показа факта наличия секрета: «задан (…9f3a, 46 симв.)». */
export function maskSecret(value: string | undefined): string {
  if (!value) return 'не задан';
  const tail = value.length >= 12 ? `…${value.slice(-4)}, ` : '';
  return `задан (${tail}${value.length} симв.)`;
}
