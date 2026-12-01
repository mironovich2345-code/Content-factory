export const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
] as const;

/** Параметр prompt OAuth-ссылки: выбор аккаунта + экран согласия (для refresh token). */
export const OAUTH_PROMPT = 'select_account consent';
