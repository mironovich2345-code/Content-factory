import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

/**
 * Единая точка чтения конфигурации.
 *
 * Принципы:
 *  - секреты читаются только из переменных окружения / локального .env;
 *  - отсутствие секрета — не ошибка загрузки, а состояние «не настроено»;
 *  - все флаги публикации и платных операций по умолчанию ВЫКЛЮЧЕНЫ;
 *  - любое значение, отличное от строки "true", считается false.
 */

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const boolFlag = z
  .string()
  .optional()
  .transform((v) => v?.trim().toLowerCase() === 'true');

const optionalSecret = z
  .string()
  .optional()
  .transform((v) => {
    const t = v?.trim();
    return t ? t : undefined;
  });

const num = (def: number) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v.trim() === '') return def;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) {
        ctx.addIssue({ code: 'custom', message: `ожидается неотрицательное число, получено "${v}"` });
        return z.NEVER;
      }
      return n;
    });

const optionalNum = z
  .string()
  .optional()
  .transform((v, ctx) => {
    if (v === undefined || v.trim() === '') return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) {
      ctx.addIssue({ code: 'custom', message: `ожидается неотрицательное число, получено "${v}"` });
      return z.NEVER;
    }
    return n;
  });

const str = (def: string) =>
  z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : def));

export const EnvSchema = z.object({
  // --- Yandex SpeechKit ---
  YANDEX_SPEECHKIT_API_KEY: optionalSecret,
  YANDEX_FOLDER_ID: optionalSecret,
  /** Модель синтеза API v3. Голос vasily с амплуа sales относится к livetts. */
  YANDEX_TTS_MODEL: str('livetts'),
  YANDEX_TTS_VOICE: str('vasily'),
  YANDEX_TTS_ROLE: str('sales'),
  YANDEX_TTS_SPEED: num(1),
  YANDEX_TTS_TIMEOUT_MS: num(60_000),
  /**
   * Тариф SpeechKit API v3, модель livetts: 0,25 ₽ за единицу тарификации,
   * единица = блок до 250 символов, считается для КАЖДОГО запроса отдельно
   * (https://aistudio.yandex.ru/ru/docs/speechkit/pricing, проверено владельцем).
   */
  YANDEX_TTS_PRICE_RUB_PER_UNIT: num(0.25),
  YANDEX_TTS_UNIT_CHARS: num(250),
  /** Максимум символов в одном запросе синтеза; длинный текст делится на фрагменты. */
  YANDEX_TTS_MAX_CHARS_PER_REQUEST: num(250),
  /** Максимум символов во всей озвучке одного вызова synthesizeLong. */
  YANDEX_TTS_MAX_TOTAL_CHARS: num(3000),
  /** Оценка темпа речи (символов в секунду при speed=1) для проверки продолжительности. */
  YANDEX_TTS_CHARS_PER_SECOND: num(14),
  YANDEX_TTS_MAX_SECONDS_PER_REQUEST: num(30),
  YANDEX_TTS_MAX_TOTAL_SECONDS: num(180),
  PYTHON_BIN: optionalSecret,

  // --- Instagram / Meta Graph API ---
  INSTAGRAM_ACCESS_TOKEN: optionalSecret,
  INSTAGRAM_ACCOUNT_ID: str('17841432601024963'),
  INSTAGRAM_EXPECTED_USERNAME: str('gena_ponyl'),
  META_GRAPH_API_VERSION: str('v27.0'),

  // --- YouTube ---
  YOUTUBE_CHANNEL_ID: str('UCg2ZExnaILzh-tX7nOXObKw'),
  /** Локальный резервный вариант: OAuth JSON клиента типа Desktop app. */
  YOUTUBE_OAUTH_CLIENT_FILE: str('secrets/youtube-oauth-client.json'),
  /** Серверный вариант (Railway): клиент типа Web application. Секрет — только в Railway Variables. */
  YOUTUBE_OAUTH_CLIENT_ID: optionalSecret,
  YOUTUBE_OAUTH_CLIENT_SECRET: optionalSecret,
  /** Путь к refresh token. По умолчанию — <CF_DATA_DIR>/secrets/youtube-token.json (на Railway это Volume). */
  YOUTUBE_TOKEN_FILE: optionalSecret,
  YOUTUBE_OAUTH_TESTING_MODE: z
    .string()
    .optional()
    .transform((v) => v?.trim().toLowerCase() !== 'false'),

  // --- Telegram ---
  TELEGRAM_BOT_TOKEN: optionalSecret,
  TELEGRAM_OWNER_ID: optionalSecret,

  // --- OpenAI ---
  OPENAI_API_KEY: optionalSecret,
  OPENAI_MODEL: optionalSecret,
  OPENAI_MAX_OUTPUT_TOKENS: num(2000),
  OPENAI_TIMEOUT_MS: num(60_000),
  OPENAI_PRICE_INPUT_USD_PER_1M: optionalNum,
  OPENAI_PRICE_OUTPUT_USD_PER_1M: optionalNum,
  /** Отдельные модели для задач (по умолчанию — OPENAI_MODEL, затем gpt-6-luna). */
  OPENAI_MODEL_RESEARCH: optionalSecret,
  OPENAI_MODEL_SCRIPTS: optionalSecret,
  OPENAI_MODEL_QC: optionalSecret,
  /**
   * CF-03.4 — ИИ-контроль качества. Бесплатные проверки (FFmpeg, звук, OCR) выполняются всегда при QC_ENABLED.
   * Платные ИИ-проверки (кадры, распознавание речи) — только при QC_AI_ENABLED=true, известной цене и подтверждённой
   * поддержке изображений моделью (QC_VISION_CONFIRMED=true). Неизвестная цена не считается нулевой.
   */
  QC_ENABLED: z
    .string()
    .optional()
    .transform((v) => v?.trim().toLowerCase() !== 'false'),
  QC_AI_ENABLED: boolFlag,
  QC_VISION_CONFIRMED: boolFlag,
  /** Входных токенов на одно изображение кадра (detail=low) по тарифам выбранной модели; не задано — цена неизвестна. */
  QC_IMAGE_INPUT_TOKENS: optionalNum,
  QC_FRAMES_MAX: num(24),
  /** Распознавание речи: none — не подключено; openai — /v1/audio/transcriptions (модель QC_ASR_MODEL). */
  QC_ASR_PROVIDER: z.enum(['none', 'openai']).default('none'),
  QC_ASR_MODEL: optionalSecret,
  /** Цена распознавания речи, $ за минуту аудио; не задано — цена неизвестна. */
  QC_ASR_USD_PER_MIN: optionalNum,
  /** Целевой бюджет ИИ-проверки одного ролика, ₽ (ориентир; превышение блокирует ИИ-часть). */
  QC_BUDGET_RUB: num(1),
  /** CF-07.2: лимит выходных токенов ИИ-редактора (включая рассуждение). Рекомендуется 8192; входит в смету, резерв и preflight. */
  QC_MAX_OUTPUT_TOKENS: num(8192),
  /** CF-07.2: reasoning.effort только для QC (minimal | low | medium | high). Пусто — как OPENAI_REASONING_EFFORT; остальные операции не затрагиваются. */
  QC_REASONING_EFFORT: optionalSecret,
  /** Автоматический цикл доработки по замечаниям — архитектурно предусмотрен, выключен до согласования. */
  QC_AUTO_REWORK: boolFlag,
  /** Переопределение тарифов: "gpt-6-luna=0.10/0.50;model=in/out" ($ за 1 млн токенов). */
  OPENAI_PRICES: optionalSecret,
  /** CF-09: модель создания анимации (по умолчанию gpt-6.2-astra), вспомогательная модель критика (по умолчанию gpt-6-luna), рассуждение, лимит одного мультфильма (жёсткий потолок 100 ₽). */
  CF09_MODEL: optionalSecret,
  CF09_MODEL_AUX: optionalSecret,
  CF09_REASONING_EFFORT: optionalSecret,
  CF09_AUX_REASONING_EFFORT: optionalSecret,
  CF09_BUDGET_RUB: num(100),
  /** CF-09.7: обмен с внешним исполнителем (HTTP-маршруты /cf09/exec/*). По умолчанию ВЫКЛЮЧЕН. */
  CF09_EXEC_ENABLED: boolFlag,
  /** CF-09.7.4: SHA-256 (64 hex) токена исполнителя; сам токен хранится только на VM. Пусто = не задан; неверный формат = ошибка запуска. */
  CF09_EXEC_TOKEN_SHA256: z
    .string()
    .optional()
    .transform((v, ctx) => {
      const t = v?.trim().toLowerCase();
      if (!t) return undefined;
      if (!/^[0-9a-f]{64}$/.test(t)) { ctx.addIssue({ code: 'custom', message: 'CF09_EXEC_TOKEN_SHA256 должен быть SHA-256: 64 шестнадцатеричных символа' }); return z.NEVER; }
      return t;
    }),
  /** Оценка стоимости минуты работы исполнителя, ₽ (аренда VM / число минут); учитывается в «прочих расходах» попытки. */
  CF09_EXEC_RUB_PER_MIN: num(0.1),
  /** Предел дискового пространства очереди обмена, МБ. */
  CF09_EXCHANGE_MAX_MB: num(1500),
  /** reasoning.effort для моделей с рассуждением (minimal | low | medium | high). Пусто — не передаётся. */
  OPENAI_REASONING_EFFORT: optionalSecret,

  // --- Tavily ---
  TAVILY_API_KEY: optionalSecret,
  TAVILY_TIMEOUT_MS: num(30_000),
  TAVILY_PRICE_USD_PER_CREDIT: optionalNum,

  // --- Экономика ---
  PAID_OPERATIONS_ALLOWED: boolFlag,
  BUDGET_PER_OPERATION_RUB: num(5),
  BUDGET_DAILY_RUB: num(20),
  BUDGET_MONTHLY_RUB: num(300),
  TARGET_COST_PER_VIDEO_RUB: num(5),
  USD_RUB_RATE: optionalNum,

  // --- Публикация (всё выключено по умолчанию) ---
  PUBLISHING_ENABLED: boolFlag,
  INSTAGRAM_PUBLISH_ENABLED: boolFlag,
  YOUTUBE_UPLOAD_ENABLED: boolFlag,
  /** CF-04: расписание публикации пакета — интервал между роликами, мин; площадки; видимость YouTube. */
  PUBLISH_INTERVAL_MIN: num(15),
  PUBLISH_PLATFORMS: str('youtube,instagram'),
  YOUTUBE_PRIVACY: z.enum(['public', 'unlisted', 'private']).default('public'),
  YOUTUBE_CATEGORY_ID: str('27'),
  /** Ожидание обработки Reels в Instagram перед публикацией, с. */
  INSTAGRAM_PROCESS_TIMEOUT_SEC: num(600),
  /** Период проверки очереди публикаций и статистики, с. */
  PUBLISH_TICK_SEC: num(30),
  TELEGRAM_SEND_ENABLED: boolFlag,
  /** Тайм-аут загрузки видео в Telegram (sendVideo / sendDocument), мс. */
  TELEGRAM_UPLOAD_TIMEOUT_MS: num(600_000),

  /** Площадки, где подтверждена интеграция ChatPlace («КАК» → Direct). Пусто — CTA-воронка нигде не показывается. */
  CHATPLACE_CONFIRMED_PLATFORMS: optionalSecret,
  /** CF-06.7: общий секрет подписи событий воронки (POST /funnel/events). Пусто — приём событий выключен. */
  FUNNEL_WEBHOOK_SECRET: optionalSecret,

  // --- Бот @gena_content_factory_bot (CF-03.1) ---
  /** Запуск бота (long polling) вместе с сервером. Выключен по умолчанию. */
  BOT_ENABLED: boolFlag,
  /** Таймаут long polling getUpdates, секунды. */
  BOT_POLL_TIMEOUT_SEC: num(25),
  /** Параллельность рендера Remotion. На Railway (1 vCPU) — 1: при 2 рендер медленнее. */
  RENDER_CONCURRENCY: num(1),
  /** Тайм-аут отрисовки одного кадра в Chromium, мс (по умолчанию Remotion — 30 000). */
  RENDER_FRAME_TIMEOUT_MS: num(120_000),
  /** Ограничение общего времени одной задачи рендера, минуты. */
  RENDER_JOB_TIMEOUT_MIN: num(60),
  /** Режим GL Chromium: default | swangle | angle | swiftshader | egl. */
  RENDER_GL: str('default'),
  /** Кадров в сегменте рендера (каждый сегмент — отдельный процесс; 0 — весь ролик одним процессом). */
  RENDER_SEGMENT_FRAMES: num(300),
  // --- Редакция (CF-03.2) ---
  /** Расписания редакции (утреннее согласование, предложение недельного исследования). */
  EDITORIAL_SCHEDULE_ENABLED: z
    .string()
    .optional()
    .transform((v) => v?.trim().toLowerCase() !== 'false'),
  EDITORIAL_TIMEZONE: str('Europe/Moscow'),
  /** Время утреннего согласования пакета сценариев (ЧЧ:ММ, часовой пояс EDITORIAL_TIMEZONE). */
  MORNING_DIGEST_TIME: str('09:00'),
  /** Сценариев в утреннем пакете. */
  DIGEST_SIZE: num(4),
  /** Отложить пакет на N часов. */
  DIGEST_POSTPONE_HOURS: num(2),
  /** День (1 — понедельник … 7 — воскресенье) и время предложения недельного исследования. */
  WEEKLY_RESEARCH_DAY: num(1),
  WEEKLY_RESEARCH_TIME: str('10:00'),
  /** Размер пула проблем и цель библиотеки сценариев на неделю. */
  RESEARCH_POOL_SIZE: num(25),
  /**
   * GENNADY 3.1: доля направления «Повестка» (высказывания предпринимателей, новости ИИ, резонансные рабочие ситуации)
   * в пуле тем и утреннем пакете. 0 — направление выключено (дополнительные поисковые запросы не выполняются).
   */
  /** CF-04: образ Геннадия по умолчанию для новых роликов (решение владельца — вариант А, chibi). /look меняет его. */
  /**
   * CF-05: Trendsee — анализатор популярных роликов (конкуренты, темы, хуки). API-контракт Trendsee в репозиториях
   * проекта не найден, поэтому адрес, путь и ключ задаются настройками; ответ приводится к единому виду (см. src/autopilot/trendsee.ts).
   * Цена запроса неизвестна → TRENDSEE_PRICE_RUB_PER_REQUEST не задан → платный запрос не выполняется (неизвестное ≠ 0).
   */
  /** Trendsee — дополнительный модуль, ВЫКЛЮЧЕН по умолчанию: без TRENDSEE_ENABLED=true не вызывается ни при каких настройках. */
  /** CF-05.2: Telegram Mini App; выключается явным MINIAPP_ENABLED=false. Кнопка появляется, когда известен публичный HTTPS-адрес. */
  MINIAPP_ENABLED: z
    .string()
    .optional()
    .transform((v) => v?.trim().toLowerCase() !== 'false'),
  TRENDSEE_ENABLED: boolFlag,
  TRENDSEE_API_URL: optionalSecret,
  TRENDSEE_API_KEY: optionalSecret,
  TRENDSEE_VIDEOS_PATH: str('/videos'),
  /** Заголовок авторизации Trendsee: Authorization (Bearer) или имя своего заголовка (ключ передаётся как есть). */
  TRENDSEE_AUTH_HEADER: str('Authorization'),
  TRENDSEE_COMPETITORS: str(''),
  TRENDSEE_KEYWORDS: str(''),
  TRENDSEE_PRICE_RUB_PER_REQUEST: optionalNum,
  /** Выгрузка Trendsee (JSON) на Volume — бесплатный источник вместо API. */
  TRENDSEE_IMPORT_FILE: optionalSecret,
  TRENDSEE_MAX_VIDEOS: num(60),
  /** Автопилот: роликов за цикл, автодоработка (максимум одна на ролик), минимальная выборка для выводов. */
  AUTOPILOT_VIDEOS: num(4),
  AUTOPILOT_AUTO_REWORK: z
    .string()
    .optional()
    .transform((v) => v?.trim().toLowerCase() !== 'false'),
  AUTOPILOT_MIN_SAMPLE: num(5),
  /**
   * CF-05.1: самостоятельный генератор. Резерв тем пополняется, когда неиспользованных меньше RESERVE_MIN_UNUSED,
   * до RESERVE_REFILL_TARGET пачками по RESERVE_REFILL_BATCH. Новости (Tavily) — раз в NEWS_EVERY_DAYS дней, по
   * NEWS_QUERIES_PER_RUN запросов, результаты кешируются. Сценарии пишутся пачками по AUTOPILOT_SCRIPT_BATCH.
   * Тема с неиспользованными углами возвращается в оборот через REUSE_COOLDOWN_DAYS дней.
   * AI_CAREER_DIR — каталог на Volume с материалами AI Career (JSON); пусто — $CF_DATA_DIR/knowledge/ai-career.
   * AUTOPILOT_SCHEDULE_TIME (ЧЧ:ММ, МСК) — присылать предложение цикла в это время каждый день (одним нажатием; пусто — выкл.).
   */
  RESERVE_MIN_UNUSED: num(10),
  RESERVE_REFILL_TARGET: num(30),
  RESERVE_REFILL_BATCH: num(25),
  NEWS_EVERY_DAYS: num(3),
  NEWS_QUERIES_PER_RUN: num(3),
  AUTOPILOT_SCRIPT_BATCH: num(2),
  REUSE_COOLDOWN_DAYS: num(14),
  AI_CAREER_DIR: optionalSecret,
  AUTOPILOT_SCHEDULE_TIME: str(''),
  /** CF-06.4: свободное место на Volume, МБ — ниже новые автоматические циклы не запускаются. */
  AUTONOMY_MIN_FREE_MB: num(250),
  /** Запуск позже этого окна (минут) после времени расписания пропускается, а не догоняется. */
  AUTONOMY_LATE_WINDOW_MIN: num(180),
  /** Цикл без изменений дольше N минут считается зависшим. */
  AUTOPILOT_STALL_MIN: num(240),
  /**
   * CF-07: источник контента. queue — производство из очереди внешних сценариев (по умолчанию): поиск тем, Tavily,
   * Trendsee, исследования, генерация тем и сценариев, пополнение резерва и редакционные расписания не запускаются.
   * editorial — прежняя самостоятельная редакция (дополнительный выключенный режим).
   */
  CONTENT_SOURCE: z.enum(['queue', 'editorial']).default('queue'),
  /** CF-07: минимальная оценка GPT-контроля (из 100) для допуска ролика; более строгие критерии QC сохраняются. */
  QC_MIN_SCORE_FLOOR: num(88),
  GENNADY_LOOK: z.enum(['classic', 'chibi', 'expressive', 'caricature']).default('chibi'),
  EDITORIAL_AGENDA_SHARE: z.coerce.number().min(0).max(1).default(0.25),
  LIBRARY_TARGET: num(28),
  /** Сценариев в одном запросе OpenAI (каждый запрос — не дороже лимита на операцию). */
  LIBRARY_BATCH: num(2),
  /** Лимит выходных токенов на запрос генерации сценариев / анализа исследования. */
  OPENAI_SCRIPT_MAX_OUTPUT_TOKENS: num(7000),
  OPENAI_RESEARCH_MAX_OUTPUT_TOKENS: num(8000),
  /** Владелец подтвердил, что ChatPlace отправляет «пакет материалов по работе с ИИ» (CTA в описаниях). */
  DESCRIPTION_CTA_MATERIAL_CONFIRMED: boolFlag,
  /** Владелец подтвердил, что ChatPlace отправляет материал, обещанный в озвученном призыве «КАК» (CF-03.3.3). */
  VIDEO_CTA_MATERIAL_CONFIRMED: boolFlag,
  /**
   * Формат еженедельных сценариев: story — сюжетные мультфильмы (как сейчас), expert — GENNADY 3.0 с тематическими
   * призывами. Переключается только после согласования эталона.
   */
  EDITORIAL_FORMAT: z.enum(['story', 'expert']).default('story'),
  /**
   * Немой предварительный рендер после утверждения. CF-03.3: по умолчанию выключен — производство идёт сразу со звуком,
   * двойного рендера нет. Включается только явным PACKAGE_PREVIEW_RENDER=true.
   */
  PACKAGE_PREVIEW_RENDER: boolFlag,
  /** Предупреждение о заполнении Volume, %. */
  VOLUME_WARN_PERCENT: num(80),

  // --- Производство со звуком (CF-03.3) ---
  /** Полноценное производство: озвучка SpeechKit, синхронизация, эффекты, музыка. Немой предпросмотр не создаётся. */
  VOICE_PRODUCTION_ENABLED: z
    .string()
    .optional()
    .transform((v) => v?.trim().toLowerCase() !== 'false'),
  /** Раздельная громкость дорожек, дБ, и музыкальная подложка. */
  AUDIO_VOICE_GAIN_DB: num(0),
  AUDIO_SFX_GAIN_DB: num(-8),
  AUDIO_MUSIC_GAIN_DB: num(-22),
  AUDIO_MUSIC_ENABLED: z
    .string()
    .optional()
    .transform((v) => v?.trim().toLowerCase() !== 'false'),
  /** Нормализация: целевая громкость (LUFS) и предел пиков (dBTP). */
  AUDIO_TARGET_LUFS: num(-14),
  AUDIO_TRUE_PEAK_DB: num(-1.5),

  /** Каталог заранее собранного бандла Remotion (задаётся в Docker-образе). */
  REMOTION_BUNDLE_DIR: optionalSecret,

  // --- Пути ---
  /** Каталог данных. По умолчанию — Railway Volume (RAILWAY_VOLUME_MOUNT_PATH), локально — ./data. */
  CF_DATA_DIR: optionalSecret,
  HTTP_TIMEOUT_MS: num(15_000),

  // --- Сервер (Railway) ---
  PORT: num(8080),
  HOST: str('0.0.0.0'),
  /** Публичный адрес сервиса (https://…). По умолчанию — https://$RAILWAY_PUBLIC_DOMAIN. */
  PUBLIC_BASE_URL: optionalSecret,
  /** Токен владельца для защищённых эндпоинтов (≥ 32 символов). Без него админ-эндпоинты выключены. */
  ADMIN_TOKEN: optionalSecret,
  /** Ключ шифрования токенов на диске (32 байта в base64). Обязателен на Railway для хранения refresh token. */
  TOKEN_ENCRYPTION_KEY: optionalSecret,
  /** Задаются самим Railway. */
  RAILWAY_ENVIRONMENT_NAME: optionalSecret,
  RAILWAY_PUBLIC_DOMAIN: optionalSecret,
  RAILWAY_VOLUME_MOUNT_PATH: optionalSecret,
  RAILWAY_SERVICE_NAME: optionalSecret,
});

type RawEnv = z.infer<typeof EnvSchema>;

export type Env = Omit<RawEnv, 'CF_DATA_DIR' | 'YOUTUBE_TOKEN_FILE'> & {
  CF_DATA_DIR: string;
  YOUTUBE_TOKEN_FILE: string;
  /** Запуск на Railway (определяется по переменным, которые задаёт Railway). */
  IS_RAILWAY: boolean;
  /** Каталог данных лежит на постоянном томе Railway (журнал бюджета переживает деплои). */
  DATA_ON_VOLUME: boolean;
};

function finalize(raw: RawEnv): Env {
  const isRailway = Boolean(raw.RAILWAY_ENVIRONMENT_NAME || raw.RAILWAY_SERVICE_NAME);
  const dataDir = raw.CF_DATA_DIR ?? raw.RAILWAY_VOLUME_MOUNT_PATH ?? 'data';
  const volume = raw.RAILWAY_VOLUME_MOUNT_PATH;
  const absData = path.resolve(PROJECT_ROOT, dataDir);
  const dataOnVolume = Boolean(volume) && (absData === path.resolve(volume!) || absData.startsWith(path.resolve(volume!) + path.sep));
  return {
    ...raw,
    CF_DATA_DIR: dataDir,
    YOUTUBE_TOKEN_FILE: raw.YOUTUBE_TOKEN_FILE ?? path.join(dataDir, 'secrets', 'youtube-token.json'),
    IS_RAILWAY: isRailway,
    DATA_ON_VOLUME: dataOnVolume,
  };
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

let dotenvLoaded = false;

/** Загружает .env (если есть) один раз. В тестах отключается через CF_DISABLE_DOTENV=1. */
export function loadDotenvOnce(): { loaded: boolean; file: string } {
  const file = path.join(PROJECT_ROOT, '.env');
  if (!dotenvLoaded && process.env.CF_DISABLE_DOTENV !== '1' && existsSync(file)) {
    loadDotenv({ path: file, quiet: true });
    dotenvLoaded = true;
  }
  return { loaded: dotenvLoaded, file };
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    const details = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new ConfigError(`Ошибка конфигурации .env:\n${details}`);
  }
  return finalize(result.data);
}

export function getEnv(source: Record<string, string | undefined> = process.env): Env {
  if (source === process.env) loadDotenvOnce();
  return parseEnv(source);
}

/** Абсолютный путь относительно корня проекта. */
export function resolveProjectPath(p: string): string {
  return path.isAbsolute(p) ? p : path.join(PROJECT_ROOT, p);
}

/** Имена переменных, которые являются секретами и никогда не выводятся целиком. */
export const SECRET_KEYS = [
  'YANDEX_SPEECHKIT_API_KEY',
  'INSTAGRAM_ACCESS_TOKEN',
  'TELEGRAM_BOT_TOKEN',
  'OPENAI_API_KEY',
  'TAVILY_API_KEY',
  'ADMIN_TOKEN',
  'TOKEN_ENCRYPTION_KEY',
  'YOUTUBE_OAUTH_CLIENT_SECRET',
  'TRENDSEE_API_KEY',
] as const;
