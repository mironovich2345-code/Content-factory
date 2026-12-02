# Content Factory на Railway — инструкция владельца

Этап: **CF-01.2**. Основное окружение — отдельный сервис **Content Factory** на Railway.
Публикация, отправка сообщений в Telegram и платные запросы по умолчанию выключены.
PostgreSQL, Redis и другие сервисы не нужны.

> Сведения о Railway основаны на моих знаниях о платформе: документация docs.railway.com из среды разработки была
> недоступна. Названия пунктов меню и ключи `railway.json` сверьте с текущим интерфейсом. При расхождении
> ориентируйтесь на интерфейс Railway.

---

## 1. Что разворачивается

| Компонент | Значение |
|---|---|
| Сборка | `Dockerfile` (Node.js 22, Python 3.13 + `yandex-ai-studio-sdk` 0.22.1, FFmpeg 7, Chromium, Remotion 4) |
| Базовый образ | `node:22-trixie-slim`, закреплён по digest |
| Конфигурация | `railway.json`: сборка по Dockerfile, healthcheck `/healthz`, 1 реплика, перезапуск при сбое |
| Процесс | `tini` → `node dist/server/main.js` от пользователя `app` (не root) |
| Порт | переменная `PORT`, её задаёт Railway (локально по умолчанию 8080) |
| Данные | Railway Volume, смонтированный в `/data`: журнал бюджета, кеш озвучки, OAuth-state, зашифрованный refresh token |
| Секреты | только Railway Variables; в образ и Git не попадают (`.dockerignore`, `.gitignore`) |
| Остановка | по SIGTERM сервис перестаёт принимать запросы, дожидается текущих (до 20 с) и выходит с кодом 0 |

### HTTP-эндпоинты (панели управления нет)

| Метод и путь | Доступ | Назначение |
|---|---|---|
| `GET /healthz` | публично | проверка живости; без секретов и без внешних запросов |
| `GET /` | публично | короткий текст: служебный сервис |
| `POST /admin/checks` | `Authorization: Bearer <ADMIN_TOKEN>`, только HTTPS | бесплатные проверки интеграций (JSON) |
| `POST /admin/youtube/auth-link` | то же | одноразовая ссылка авторизации YouTube |
| `GET /oauth/youtube/callback` | только с одноразовым `state` | возврат из Google после авторизации |

Защита админ-эндпоинтов:
- без `ADMIN_TOKEN` длиной от 32 символов они выключены;
- токен сравнивается за постоянное время;
- после 10 неудачных попыток с одного IP — блокировка на 15 минут;
- запросы по HTTP (не HTTPS) отклоняются;
- тело запроса ограничено 16 КБ.

Платных операций, публикаций и отправки сообщений через HTTP нет.

---

## 2. Подключение — пошагово

### Шаг 1. Создать сервис
1. В Railway откройте проект (или создайте новый пустой) → **New** → **GitHub Repo** → `content-factory`.
2. В настройках сервиса: имя **Content Factory**, ветка `claude/cf01-foundation-voydqn` (после слияния — `main`).
3. Сборщик определится по `railway.json` (Dockerfile). Число реплик — **1**.

> Railway начинает сборку сразу после подключения репозитория. Сборка и работа сервиса тарифицируются Railway
> (см. раздел 5). Если хотите сначала всё настроить, сразу добавьте Volume и переменные (шаги 2–3): каждое
> изменение переменных запускает новый деплой.

### Шаг 2. Volume (обязательно)
1. В сервисе: **+ New → Volume** (или правый клик по сервису → Attach Volume).
2. **Mount path: `/data`**.
3. Размер: на пилоте **1 ГБ** достаточно. Журнал бюджета весит килобайты, одна реплика озвучки — около 30 КБ.
   На этапе рендера (CF-02+) объём нужно будет пересмотреть.

Без Volume сервис работает, но **платные операции блокируются кодом**: журнал бюджета обнулялся бы при каждом
деплое, и лимиты перестали бы работать. В логах при старте будет строка `постоянный том: НЕТ`.

Сервис с Volume работает в одной реплике; при деплое возможен короткий простой. Для пилота это допустимо.

### Шаг 3. Переменные (Railway Variables → Raw Editor)
Вставьте блок из файла [`.env.railway.example`](../.env.railway.example), затем заполните пустые значения
в интерфейсе Railway. Ключи не отправляйте в чат.

Сгенерируйте два служебных секрета у себя на компьютере (PowerShell, криптостойкий генератор):

```powershell
# ADMIN_TOKEN — 64 hex-символа
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString('x2') })
# TOKEN_ENCRYPTION_KEY — 32 байта в base64
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
```

(macOS/Linux: `openssl rand -hex 32` и `openssl rand -base64 32`.) Если Railway предлагает «запечатать» (Seal)
переменную, сделайте это для всех секретов.

`TOKEN_ENCRYPTION_KEY` не меняйте после авторизации YouTube: со старым токеном новый ключ не сработает,
и авторизацию придётся пройти заново.

### Шаг 4. Домен и Redirect URI
1. Сервис → **Settings → Networking → Generate Domain**. Получится адрес вида `content-factory-xxxx.up.railway.app`.
2. **Redirect URI для Google = `https://<ваш-домен>/oauth/youtube/callback`**,
   например `https://content-factory-xxxx.up.railway.app/oauth/youtube/callback`.
   Сервис сам выводит точное значение: `railway ssh`, затем `cf youtube:redirect-uri`.
   Домен известен только после генерации, поэтому точный адрес назову, когда вы его пришлёте.
3. Своему домену соответствует переменная `PUBLIC_BASE_URL=https://ваш.домен`.

### Шаг 5. OAuth-клиент YouTube типа Web application
Нынешний клиент **Desktop Application** не подходит для сервера: у него нет HTTPS callback. Его оставляем как
локальный резервный вариант (`npm run youtube:auth` на компьютере).

1. Google Cloud Console → проект **Content Factory** → **APIs & Services → Credentials → Create credentials →
   OAuth client ID**.
2. Application type: **Web application**, имя: `Content Factory Railway`.
3. **Authorized redirect URIs:** точный URI из шага 4 (без завершающего слеша).
   JavaScript origins не нужны.
4. Скопируйте **Client ID** и **Client secret** в Railway Variables:
   `YOUTUBE_OAUTH_CLIENT_ID`, `YOUTUBE_OAUTH_CLIENT_SECRET`.
5. Экран согласия остаётся в режиме **Testing**, тестовый пользователь уже добавлен, области доступа прежние.

### Шаг 6. Проверить, что сервис живой
Откройте `https://<домен>/healthz` — ожидается `{"status":"ok","service":"content-factory","stage":"CF-01",…}`.

### Шаг 7. Авторизация YouTube владельцем
1. Установите Railway CLI и выполните `railway login`, затем `railway link` (выберите проект и сервис).
2. `railway ssh` — откроется оболочка внутри контейнера.
3. `cf youtube:web-link` — команда выведет одноразовую ссылку. Она действует 10 минут, её можно открыть один раз.
4. Откройте ссылку в браузере, войдите тестовым пользователем и выберите канал **Gena**.
   Предупреждение «Google hasn't verified this app» в режиме Testing ожидаемо: нажмите *Continue*.
5. Страница «**Канал подтверждён**» означает, что refresh token сохранён на Volume в зашифрованном виде.
   Если авторизован другой канал, увидите «Не тот канал», и токен **не будет** сохранён.
6. Проверка: `cf check youtube youtube-analytics`.

Режим Testing: авторизация действует **7 дней**. `cf check` за сутки предупредит, после истечения покажет код
`TOKEN_EXPIRED`. Продление — повтор шагов 2–5.

Альтернатива без SSH: `POST /admin/youtube/auth-link` с `ADMIN_TOKEN` (см. шаг 8) вернёт ту же ссылку в JSON.

### Шаг 8. Проверки интеграций
**Вариант A (рекомендуется): защищённая серверная команда**

```sh
railway ssh
cf doctor            # окружение без сети
cf check             # все бесплатные проверки
cf check --json      # то же в JSON
cf check telegram youtube
```

**Вариант B: HTTP с токеном владельца** (с вашего компьютера, PowerShell 7).
Токен вводится скрыто и не попадает в историю команд:

```powershell
$t = Read-Host "ADMIN_TOKEN" -MaskInput
Invoke-RestMethod -Method Post -Uri "https://<домен>/admin/checks" -Headers @{ Authorization = "Bearer $t" } |
  Select-Object -ExpandProperty results | Format-Table key, status, code, recommendation -Wrap
```

Состав проверок:

| Проверка | Что делает | Стоимость |
|---|---|---|
| `telegram` | `getMe`, `getWebhookInfo` | бесплатно |
| `instagram` | профиль, квота публикаций (только чтение) | бесплатно |
| `youtube` | обновление токена, `channels.list?mine=true`, сверка Channel ID | 1 ед. квоты YouTube |
| `youtube-analytics` | отчёт за 28 дней | бесплатно (квота Analytics) |
| `openai` | `GET /v1/models` | бесплатно |
| `tavily` | `GET /usage` | кредиты не расходуются |
| `speechkit` | каталог model/voice/role, ключи, SDK и **сборка запроса без отправки** (`model=livetts voice=vasily role=sales MP3 LUFS`) | бесплатно; статус «требуется платный тест» |
| `ffmpeg` | кодирование 1 с MP3 и чтение через ffprobe | локально |
| `remotion` | рендер тестового кадра в Chromium | локально, около 15 с и около 1,3 ГБ ОЗУ |

У каждого результата есть `status`, `code` (`OK`, `CONFIG_MISSING`, `AUTH_REJECTED`, `FORBIDDEN`,
`RATE_LIMITED`, `TIMEOUT`, `NETWORK`, `CHANNEL_MISMATCH`, `TOKEN_EXPIRED`, `PAID_TEST_REQUIRED`, …) и
`recommendation`. Секреты в выводе маскируются.

При старте и перезапуске контейнера проверки и платные запросы **не выполняются**.

### Шаг 9. Telegram ID владельца
`railway ssh`, затем `cf telegram:whoami`. Предварительно отправьте боту `/start` из личного чата.
Бот ничего не отправляет. Впишите свой ID в переменную `TELEGRAM_OWNER_ID`.

### Шаг 10. Платный тест SpeechKit (только по вашему решению)
Стоимость: **один запрос, 36 символов → 1 единица → 0,25 ₽** по расчётному тарифу. Если тариф в переменных
изменён и тест стал бы дороже 0,25 ₽, команда откажется работать.

1. В Variables временно задайте `PAID_OPERATIONS_ALLOWED=true` (запустится новый деплой).
2. `railway ssh`, затем `cf speechkit:paid-test --confirm`.
3. Верните `PAID_OPERATIONS_ALLOWED=false`.

Запуск без `--confirm` ничего не отправляет. Запрос проходит через BudgetGuard (резерв, лимиты 5/50/300 ₽)
и записывается в журнал на Volume. Сводка: `cf costs`.

---

## 3. Переменные

| Переменная | Значение по умолчанию | Секрет | Назначение |
|---|---|---|---|
| `YANDEX_SPEECHKIT_API_KEY` | — | да | ключ сервисного аккаунта |
| `YANDEX_FOLDER_ID` | — | | каталог Yandex Cloud |
| `YANDEX_TTS_MODEL` | `livetts` | | модель API v3 (vasily/sales относятся к livetts) |
| `YANDEX_TTS_VOICE` / `_ROLE` / `_SPEED` | `vasily` / `sales` / `1` | | утверждённый голос; LiveTTS не поддерживает скорость ≠ 1 |
| `YANDEX_TTS_PRICE_RUB_PER_UNIT` / `_UNIT_CHARS` | `0.25` / `250` | | тариф livetts: блок 250 символов в каждом запросе |
| `YANDEX_TTS_MAX_CHARS_PER_REQUEST` | `250` | | лимит одного запроса |
| `INSTAGRAM_ACCESS_TOKEN` | — | да | System User Token (только чтение) |
| `INSTAGRAM_ACCOUNT_ID` / `_EXPECTED_USERNAME` | `17841432601024963` / `gena_ponyl` | | сверка аккаунта |
| `META_GRAPH_API_VERSION` | `v27.0` | | |
| `YOUTUBE_CHANNEL_ID` | `UCg2ZExnaILzh-tX7nOXObKw` | | целевой канал (запись только в него) |
| `YOUTUBE_OAUTH_CLIENT_ID` | — | | клиент Web application |
| `YOUTUBE_OAUTH_CLIENT_SECRET` | — | да | |
| `YOUTUBE_OAUTH_TESTING_MODE` | `true` | | срок авторизации 7 дней |
| `TOKEN_ENCRYPTION_KEY` | — | да | AES-256-GCM для refresh token на томе |
| `TELEGRAM_BOT_TOKEN` | — | да | |
| `TELEGRAM_OWNER_ID` | — | | allowlist владельца |
| `OPENAI_API_KEY` | — | да | |
| `OPENAI_MODEL` | `gpt-6-luna` (по умолчанию в коде) | | основная модель; gpt-5-mini запрещена (отключение 11.12.2026) |
| `OPENAI_MODEL_RESEARCH` / `_SCRIPTS` / `_QC` | = `OPENAI_MODEL` | | модели задач; автоматического переключения нет |
| `OPENAI_PRICES` | — | | тарифы других моделей `model=in/out;…`; тариф gpt-6-luna встроен ($0,10 / $0,50) |
| `OPENAI_REASONING_EFFORT` | — | | reasoning.effort; пусто — не передаётся |
| `OPENAI_PRICE_*`, `OPENAI_MAX_OUTPUT_TOKENS` | —, `2000` | | устаревшие тарифы (только для `OPENAI_MODEL`); без тарифа генерация блокируется |
| `TAVILY_API_KEY` | — | да | |
| `TAVILY_PRICE_USD_PER_CREDIT`, `USD_RUB_RATE` | — | | |
| `PAID_OPERATIONS_ALLOWED` | `false` | | общий выключатель платных операций |
| `BUDGET_PER_OPERATION_RUB` / `_DAILY_` / `_MONTHLY_` | `5` / `20` / `300` | | лимиты расходов на API (CF-05: дневной лимит в коде снижен с 50 до 20 ₽; значения в Railway самостоятельно не менялись — проверьте, что там 20) |
| `TRENDSEE_API_URL`, `TRENDSEE_API_KEY` | — | ключ — да | CF-05, анализатор конкурентов. Контракт API Trendsee в репозиториях не найден: адрес, путь (`TRENDSEE_VIDEOS_PATH`) и заголовок (`TRENDSEE_AUTH_HEADER`) задаются настройками |
| `TRENDSEE_PRICE_RUB_PER_REQUEST` | — | | цена запроса, ₽; пока не задана — платный запрос Trendsee не выполняется |
| `TRENDSEE_IMPORT_FILE`, `TRENDSEE_COMPETITORS`, `TRENDSEE_KEYWORDS`, `TRENDSEE_MAX_VIDEOS` | —, —, —, `60` | | бесплатная выгрузка Trendsee (JSON) на Volume; конкуренты и ключевые слова выборки |
| `AUTOPILOT_VIDEOS`, `AUTOPILOT_AUTO_REWORK`, `AUTOPILOT_MIN_SAMPLE` | `4`, `true`, `5` | | автопилот: роликов за цикл, одна автодоработка на ролик, минимум роликов в группе для выводов |
| `TRENDSEE_ENABLED` | `false` | | CF-05.1: Trendsee — дополнительный модуль, выключен; без `true` не вызывается и в цену цикла не входит |
| `RESERVE_MIN_UNUSED`, `RESERVE_REFILL_TARGET`, `RESERVE_REFILL_BATCH` | `10`, `30`, `25` | | резерв тем: порог автопополнения (неиспользованных меньше 10), до скольких пополнять, тем за один запрос |
| `NEWS_EVERY_DAYS`, `NEWS_QUERIES_PER_RUN` | `3`, `3` | | Tavily периодически: новости обновляются раз в N дней, N запросов за обновление; в промежутке — кеш |
| `AUTOPILOT_SCRIPT_BATCH`, `REUSE_COOLDOWN_DAYS` | `2`, `14` | | сценарии пачками; через сколько дней к теме можно вернуться с другим углом |
| `AI_CAREER_DIR` | `$CF_DATA_DIR/knowledge/ai-career` | | JSON-материалы AI Career на Volume (вне git); нет каталога — встроенные принципы |
| `AUTOPILOT_SCHEDULE_TIME` | пусто | | `ЧЧ:ММ` МСК: раз в сутки присылать предложение цикла (платное — только после подтверждения) |
| `MINIAPP_ENABLED` | `true` | | CF-05.2: Mini App на `/app`; кнопка в боте появляется, когда известен публичный https-адрес (`PUBLIC_BASE_URL` / `RAILWAY_PUBLIC_DOMAIN`). Доступ — только владельцы из `TELEGRAM_OWNER_ID` по подписи initData |
| `GENNADY_LOOK` | `chibi` | | образ Геннадия по умолчанию (А — большая голова); `/look` меняет выбор |
| `EDITORIAL_AGENDA_SHARE` | `0.25` | | доля «Повестки» в пуле тем |
| `PUBLISHING_ENABLED`, `INSTAGRAM_PUBLISH_ENABLED`, `YOUTUBE_UPLOAD_ENABLED`, `TELEGRAM_SEND_ENABLED` | `false` | | на CF-01 публикация запрещена кодом в любом случае |
| `BOT_ENABLED` | `false` | | запуск бота (long polling) вместе с сервером, CF-03.1 |
| `BOT_POLL_TIMEOUT_SEC` | `25` | | таймаут long polling |
| `TELEGRAM_UPLOAD_TIMEOUT_MS` | `600000` | | тайм-аут загрузки видео в Telegram; доставка — отдельная очередь |
| `RENDER_CONCURRENCY` | `1` | | потоки рендера; на 1 vCPU — только 1 |
| `RENDER_FRAME_TIMEOUT_MS` | `120000` | | тайм-аут отрисовки одного кадра |
| `RENDER_JOB_TIMEOUT_MIN` | `60` | | ограничение общего времени задачи рендера |
| `RENDER_GL` | `default` | | режим GL Chromium; `swangle` в 3,9 раза медленнее на 1 vCPU |
| `RENDER_SEGMENT_FRAMES` | `300` | | кадров в сегменте (каждый — отдельный процесс) |
| `EDITORIAL_SCHEDULE_ENABLED` | `true` | | расписания редакции CF-03.2 |
| `EDITORIAL_TIMEZONE` / `MORNING_DIGEST_TIME` / `DIGEST_SIZE` | `Europe/Moscow` / `09:00` / `4` | | утреннее согласование |
| `WEEKLY_RESEARCH_DAY` / `WEEKLY_RESEARCH_TIME` | `1` / `10:00` | | предложение недельного исследования (запуск — кнопкой) |
| `RESEARCH_POOL_SIZE` / `LIBRARY_TARGET` / `LIBRARY_BATCH` | `25` / `28` / `2` | | пул проблем, сценариев в неделю, сценариев в запросе |
| `OPENAI_SCRIPT_MAX_OUTPUT_TOKENS` / `OPENAI_RESEARCH_MAX_OUTPUT_TOKENS` | `7000` / `8000` | | верхняя граница оценки и ответа |
| `DESCRIPTION_CTA_MATERIAL_CONFIRMED` | `false` | | CTA «пакет материалов» в описаниях — только после проверки ChatPlace |
| `VIDEO_CTA_MATERIAL_CONFIRMED` | `false` | | озвученный призыв «КАК» в ролике — только после проверки материала в ChatPlace |
| `EDITORIAL_FORMAT` | `story` | | `expert` — еженедельные сценарии GENNADY 3.0 (после согласования эталона) |
| `PACKAGE_PREVIEW_RENDER` | `false` | | немой предварительный рендер — только по явному запросу |
| `VOICE_PRODUCTION_ENABLED` | `true` | | производство со звуком (CF-03.3) |
| `AUDIO_VOICE_GAIN_DB` / `AUDIO_SFX_GAIN_DB` / `AUDIO_MUSIC_GAIN_DB` | `0` / `-8` / `-22` | | раздельная громкость речи, эффектов, музыки |
| `AUDIO_MUSIC_ENABLED` | `true` | | музыкальная подложка (собственная генерация) |
| `AUDIO_TARGET_LUFS` / `AUDIO_TRUE_PEAK_DB` | `-14` / `-1.5` | | нормализация громкости и предел пиков |
| `VOLUME_WARN_PERCENT` | `80` | | предупреждение о заполнении Volume |
| `REMOTION_BUNDLE_DIR` | `/app/remotion-bundle` | | готовая сборка Remotion в образе; не менять |
| `CHATPLACE_CONFIRMED_PLATFORMS` | пусто | | площадки с подтверждённым ChatPlace; пусто — нейтральный финал |
| `ADMIN_TOKEN` | — | да | доступ к `/admin/*` (≥ 32 символов) |
| `CF_DATA_DIR` | `/data` | | каталог на Volume |
| `PUBLIC_BASE_URL` | — | | только для собственного домена |
| `PORT`, `RAILWAY_PUBLIC_DOMAIN`, `RAILWAY_VOLUME_MOUNT_PATH`, `RAILWAY_ENVIRONMENT_NAME` | задаёт Railway | | не указывать вручную |

---

## 4. Лимиты ресурсов Railway

Замеры в собранном образе: простой — около 60 МБ ОЗУ; бесплатные проверки — доли секунды CPU;
рендер одного кадра Remotion — пик около 1,3 ГБ ОЗУ, около 15 с.

| Режим | vCPU | ОЗУ | Volume | Комментарий |
|---|---|---|---|---|
| Проверка интеграций (сейчас) | 0,5 | 512 МБ | 1 ГБ | без проверки `remotion` |
| Проверка интеграций + `remotion` | 1 | 2 ГБ | 1 ГБ | рекомендую на CF-01.2 |
| Рендер роликов (CF-02+, гипотеза) | 2 | 4 ГБ | 5 ГБ | 1 рендер одновременно; уточним замером на реальной композиции 1080×1920 |

Лимиты задаются в настройках сервиса (Resource limits), если ваш тариф Railway это позволяет.

## 5. Два разных вида расходов

| | Расходы на API | Расходы Railway |
|---|---|---|
| Что это | SpeechKit, OpenAI, Tavily | CPU, ОЗУ, Volume, исходящий трафик сервиса |
| Кто контролирует | **BudgetGuard** в коде: 5 / 50 / 300 ₽, резерв, журнал на Volume | **Railway Billing**: лимит расходов и уведомления в аккаунте Railway |
| Связь | BudgetGuard **не видит и не ограничивает** счёт Railway | Railway не знает о лимитах BudgetGuard |

Рекомендация: в Railway задайте жёсткий лимит расходов (Usage limit) и уведомление. Актуальные тарифы смотрите
на railway.com/pricing. Я не указываю цены, потому что не смог их проверить.

## 6. Исправления по итогам пилота (CF-01.4)

- **SpeechKit:** модель `livetts` теперь передаётся явно, подсказка скорости для LiveTTS не отправляется.
  Несовместимые сочетания модели, голоса, амплуа и скорости отклоняются до резерва бюджета. Автоматической подмены
  голоса или модели нет. Бесплатная проверка: `cf speechkit:dry-run`.
- **Chromium:** `HOME`, `XDG_CONFIG_HOME` и `XDG_CACHE_HOME` задаются в образе (`docker/runtime-env.sh`):
  `<CF_DATA_DIR>/tmp`, `…/chromium-config`, `…/chromium-cache`, каталоги создаются с правами `app`.
  Переменные, которые вы вручную добавили в Railway, совпадают с этими значениями: их можно оставить или удалить.
- **YouTube:** OAuth-ссылка содержит `prompt=select_account consent`. Действующий refresh token при деплое не меняется.

## 7. CF-02: рендер и Character Gallery на сервере (после деплоя ветки CF-02)

- `cf episode:validate src/video/episodes/ai-replacement.json` — проверка сценария.
- `RENDER_CONCURRENCY=1 cf render:episode src/video/episodes/ai-replacement.json --platform youtube` — MP4 в
  `/data/renders` (на 1 vCPU / 2 ГБ около 17 минут, пик памяти около 1,35 ГБ).
- `cf gallery:build`, затем `cf gallery:link` — одноразовая ссылка на `https://<домен>/gallery/`
  (сессия 12 часов, только HTTPS, нужен `ADMIN_TOKEN`).

## 8. Резервный локальный вариант
Локально всё работает как раньше:
- `npm run doctor`, `npm run check`;
- `npm run youtube:auth` — Desktop-клиент;
- `.\setup.cmd` — мастер для Windows.

Локальный refresh token хранится в `data/secrets/youtube-token.json`. Если задан `TOKEN_ENCRYPTION_KEY`,
файл шифруется.
