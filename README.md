# AI CONTENT FACTORY

Автоматизированное производство коротких анимационных роликов о бизнесе, карьере, работе, экономике и ИИ.
Главный герой — **Геннадий**: антропоморфный серый кот в чёрном костюме, белой рубашке и красном галстуке.

Целевой процесс: тренды → идеи → согласование → сценарий → раскадровка → озвучка → программная анимация →
монтаж → согласование в Telegram → публикация → аналитика.

> **Текущий этап: CF-01.2 — перенос на Railway.** Основное окружение — сервис Content Factory на Railway.
> Публикация запрещена в коде, платные запросы выключены, движка анимации пока нет (есть только smoke-тест Remotion).

---

## CF-02: мультвселенная Геннадия

Собственная 2D-мультвселенная на Remotion без платных генераторов изображений и видео.
- Визуальный стандарт и персонажи — [`docs/UNIVERSE.md`](docs/UNIVERSE.md); отчёт — [`docs/CF-02-REPORT.md`](docs/CF-02-REPORT.md).
- Ролик = JSON эпизода (`src/video/episodes/*.json`), один движок рендерит любой эпизод.

| Команда | Назначение |
|---|---|
| `npm run episode:validate` | проверить демо-эпизод (схема, длительность, субтитры, безопасные зоны) |
| `npm run render:frames -- 3 14 29` | кадры по секундам → `out/demo/frames` |
| `npm run render:demo` | полный MP4 → `out/demo/ai-replacement-youtube.mp4` |
| `npm run gallery:build` | Character Gallery → `out/gallery/index.html` |
| `cf render:episode <json> --platform youtube` | рендер на сервере (в `<CF_DATA_DIR>/renders`) |
| `cf gallery:build` / `cf gallery:link` | галерея на сервере и одноразовая защищённая ссылка на неё |

---

## Основной вариант: Railway

Полная инструкция — в [`docs/RAILWAY.md`](docs/RAILWAY.md). Требования будущих этапов (ChatPlace, CTA, UTM) — в [`docs/ROADMAP.md`](docs/ROADMAP.md). Коротко:

1. Railway → **New → GitHub Repo** → `content-factory`, сервис **Content Factory**, 1 реплика (сборка по `Dockerfile` из `railway.json`).
2. **Volume** с mount path **`/data`** (1 ГБ на пилоте). Без него платные операции блокируются.
3. **Variables → Raw Editor**: вставить [`.env.railway.example`](.env.railway.example) и заполнить ключи в интерфейсе Railway.
4. **Generate Domain** → Redirect URI `https://<домен>/oauth/youtube/callback` → OAuth-клиент **Web application** в Google Cloud.
5. `https://<домен>/healthz` → `{"status":"ok"}`.
6. `railway ssh`, затем `cf youtube:web-link` (авторизация канала Gena) и `cf check` (бесплатные проверки).

| Серверная команда (`railway ssh`) | Назначение |
|---|---|
| `cf doctor` | окружение без сети |
| `cf check [--json] [проверки…]` | бесплатные проверки: telegram, instagram, youtube, youtube-analytics, openai, tavily, speechkit, ffmpeg, remotion |
| `cf youtube:redirect-uri` | точный Redirect URI |
| `cf youtube:web-link` | одноразовая ссылка авторизации YouTube (10 мин) |
| `cf telegram:whoami` | ID отправителей сообщений боту (бот ничего не отправляет) |
| `cf speechkit:dry-run` | **бесплатно**: собрать запрос SpeechKit без отправки (model/voice/role/формат) |
| `cf speechkit:paid-test --confirm` | **платный** тест SpeechKit, 0,25 ₽; только при `PAID_OPERATIONS_ALLOWED=true` |
| `cf costs` | журнал расходов на API (на Volume) |

Локальная сборка и проверка образа: `npm run docker:build`, затем `docker run -p 8080:8080 content-factory:local`.

---

## Резервный вариант: локальный мастер настройки (Windows)

Мастер сам проверит и при вашем согласии установит Node.js, Python и FFmpeg, затем попросит ключи
(без отображения на экране), выбор OAuth JSON, авторизацию YouTube и подтверждение Telegram ID.
После этого он запустит только бесплатные проверки и сохранит обезличенный отчёт.

1. Скачайте проект: на странице репозитория **Code → Download ZIP**, распакуйте, например, в
   `C:\Users\<вы>\Documents\content-factory`. Если Git уже установлен:
   `git clone -b claude/cf01-foundation-voydqn https://github.com/mironovich2345-code/content-factory.git`.
2. Откройте эту папку в Проводнике, кликните по адресной строке, введите `powershell` и нажмите Enter.
3. Выполните одну команду:

   ```powershell
   .\setup.cmd
   ```

4. Отвечайте на вопросы мастера. Ключи вставляйте правым кликом или Ctrl+V и нажимайте Enter: символы на экране
   не появятся, так и должно быть.

Мастер можно запускать повторно. Существующие значения он показывает в замаскированном виде и меняет только
после вашего «д». Если мастер установил Node.js, он попросит закрыть окно и снова выполнить `.\setup.cmd`.

### Что делает мастер по шагам

| Шаг | Действие | Где хранится результат |
|---|---|---|
| 1 | Проверка Node.js 20.11+, Python 3.10+, FFmpeg, Git | — |
| 2 | Установка недостающего через `winget` — только после вашего «д»; `npm ci`; Python-окружение с `yandex-ai-studio-sdk` | `node_modules\`, `python\.venv\` |
| 3 | Создание `.env` из шаблона (существующий не перезаписывается) | `.env` |
| 4 | Ввод ключей без отображения: SpeechKit, ID каталога, Instagram, Telegram, OpenAI, Tavily | `.env` |
| 5 | Выбор скачанного OAuth JSON в стандартном окне Windows; проверка типа «Desktop app» | `secrets\youtube-oauth-client.json` |
| 6–7 | Авторизация YouTube в браузере и проверка, что выбран канал `UCg2ZExnaILzh-tX7nOXObKw` | `secrets\youtube-token.json` |
| 8 | Telegram ID: вы отправляете боту одноразовый код, мастер находит отправителя через `getUpdates` и спрашивает «Это вы?» | `.env` (`TELEGRAM_OWNER_ID`) |
| 9 | Бесплатные проверки всех интеграций | — |
| 10 | Обезличенный отчёт без ключей, ID и путей профиля | `data\reports\setup-report-*.md` |

`.env`, `secrets\` и `data\` исключены из Git. Ключи не попадают в историю PowerShell: их читает
мастер на Node.js в режиме без эха, а не командная строка.

---

## Содержание

1. [Что умеет проект](#что-умеет-проект)
2. [Структура проекта](#структура-проекта)
3. [Ручная установка на Windows](#ручная-установка-на-windows-без-мастера)
4. [Команды](#команды)
5. [Безопасность и экономика](#безопасность-и-экономика)
6. [Известные ограничения](#известные-ограничения)

## Что умеет проект

| Модуль | Что сделано |
|---|---|
| `setup` | Мастер настройки (см. выше) |
| `doctor` | Проверка окружения **без сети и без расходов** |
| `check` | **Реальные** read-only запросы к API (только бесплатные эндпоинты) с пометкой «реальный запрос» / «без сети» |
| Yandex SpeechKit | Официальный `yandex-ai-studio-sdk`: vasily / sales / MP3 / LUFS. Тариф livetts 0,25 ₽ за блок 250 символов в каждом запросе. Проверка длины и продолжительности, деление длинного текста по смыслу, склейка через FFmpeg, кеш |
| Instagram | Чтение профиля и квоты. Публикация заблокирована; **реклама в Instagram запрещена политикой в коде** |
| YouTube | OAuth через браузер (loopback + PKCE), проверка Channel ID, предупреждение об истечении авторизации. Запись заблокирована |
| Telegram | `getMe`, ID владельца по одноразовому коду, allowlist. Отправка сообщений выключена |
| OpenAI / Tavily | Платные вызовы только через резерв бюджета; повтор того же запроса блокируется |
| Расходы | Резерв до отправки, межпроцессная блокировка, неопределённые исходы, аварийный стоп, сверка с биллингом |
| Сценарий | JSON-схема мультфильма + валидатор с проверками маркировки рекламы (38-ФЗ) |

## Структура проекта

```
content-factory/
├─ setup.cmd                     # ← запуск мастера настройки на Windows
├─ scripts/setup/setup.ps1       # шаги 1–2 мастера (проверка/установка программ)
├─ src/
│  ├─ config/                    # env.ts (значения по умолчанию), envFile.ts (безопасная правка .env)
│  ├─ core/
│  │  ├─ budget.ts               # резервы, лимиты, аварийный стоп, классификация ошибок
│  │  ├─ ledger.ts               # журнал (JSONL) + межпроцессная блокировка
│  │  ├─ publishing.ts           # запрет публикации на CF-01 + политика рекламы по площадкам
│  │  ├─ audio.ts                # склейка MP3 и длительность (FFmpeg)
│  │  ├─ http.ts, redact.ts, cache.ts, logger.ts, errors.ts
│  ├─ adapters/
│  │  ├─ speechkit/              # адаптер, деление текста, Python-транспорт
│  │  ├─ youtube/                # OAuth, токен и срок его действия, защита канала
│  │  ├─ instagram.ts, telegram.ts, openai.ts, tavily.ts, pricing.ts
│  ├─ schema/scenario.ts         # схема сценария (источник истины)
│  ├─ cli/                       # команды и мастер (commands/setupWizard.ts, prompt.ts)
│  └─ video/                     # Remotion smoke-композиция
├─ python/                       # воркер SpeechKit + requirements.txt
├─ schemas/ examples/ tests/ docs/
├─ secrets/  data/  out/         # создаются локально, исключены из Git
```

## Ручная установка на Windows (без мастера)

Все команды выполняются в **PowerShell** из папки проекта.

```powershell
winget install OpenJS.NodeJS.LTS
winget install Python.Python.3.12
winget install Gyan.FFmpeg
winget install Git.Git
# закройте и снова откройте PowerShell
npm.cmd ci
py -3.12 -m venv python\.venv
python\.venv\Scripts\python.exe -m pip install -r python\requirements.txt
Copy-Item .env.example .env
notepad .env                      # впишите ключи; файл не попадает в Git
npm.cmd run doctor
npm.cmd run youtube:auth          # OAuth JSON предварительно положите в secrets\youtube-oauth-client.json
npm.cmd run telegram:whoami
npm.cmd run check
```

`npm.cmd` вместо `npm` работает даже при запрете выполнения скриптов `npm.ps1` политикой PowerShell.

### Проверки интеграций

| Интеграция | Запрос | Стоимость | Статус без реального запроса |
|---|---|---|---|
| Telegram | `getMe`, `getWebhookInfo` | бесплатно | — |
| Instagram | профиль + `content_publishing_limit` | бесплатно | — |
| YouTube | `channels.list?mine=true` (1 ед. квоты) + Analytics | бесплатно | — |
| OpenAI | `GET /v1/models` | бесплатно | — |
| Tavily | `GET /usage` | кредиты не расходуются | — |
| SpeechKit | бесплатного проверочного запроса **нет** | 1 запрос = 0,25 ₽ | **«требуется платный тест»** |

Платный тест SpeechKit выполняется только по вашему решению:

```powershell
# в .env временно: PAID_OPERATIONS_ALLOWED=true
npm.cmd run cf -- speechkit:paid-test --confirm
# после проверки верните PAID_OPERATIONS_ALLOWED=false
```

## Команды

| Команда | Назначение |
|---|---|
| `npm run build` / `npm start` | сборка в `dist/` и запуск HTTP-сервиса (как на Railway) |
| `npm run cf -- speechkit:paid-test --confirm` | платный тест SpeechKit (0,25 ₽) |
| `npm run cf -- youtube:web-link` | серверная авторизация YouTube (Web-клиент) |
| `.\setup.cmd` | мастер настройки (Windows) |
| `npm run setup` | мастер без шагов 1–2 (если программы уже установлены) |
| `npm run doctor` | диагностика без сети |
| `npm run check [-- <интеграции>]` | реальные read-only проверки |
| `npm run youtube:auth` | OAuth YouTube в браузере |
| `npm run telegram:whoami` | показать ID отправителей сообщений боту |
| `npm run costs` | журнал расходов, резервы, требующие сверки, аварийный стоп |
| `npm run cf -- costs:resolve <id> --actual <₽>` | сверить неопределённый резерв с биллингом |
| `npm run cf -- budget:unlock --confirm` | снять аварийный стоп после разбора причины |
| `npm run scenario:validate -- <file>` | проверить сценарий и оценить стоимость озвучки |
| `npm run schema:generate` | пересобрать `schemas/scenario.schema.json` |
| `npm run remotion:smoke` | рендер тестового кадра |
| `npm run lint` / `typecheck` / `test` | качество кода |
| `npm run secrets:scan` | поиск секретов в файлах Git и во всей истории |
| `npm run verify` | lint + typecheck + test + secrets:scan |

## Безопасность и экономика

### Публикация

Защищена уровнями (`src/core/publishing.ts`):

0. **Политика рекламы по площадкам.** В Instagram рекламные публикации запрещены всегда. ERID, рекламодатель и
   пометка «Реклама» этот запрет не снимают, переменной окружения для него нет. Изменение возможно только
   отдельным решением владельца после консультации юриста.
1. Этап проекта: на CF-01 публикация запрещена **в коде**, независимо от `.env`.
2. `PUBLISHING_ENABLED=true`.
3. Флаг платформы (`INSTAGRAM_PUBLISH_ENABLED`, `YOUTUBE_UPLOAD_ENABLED`).
4. Одобрение владельцем **конкретной версии** ролика (sha256 файла + Telegram ID из allowlist).

Для YouTube запись дополнительно невозможна без подтверждения, что авторизован канал `UCg2ZExnaILzh-tX7nOXObKw`.

### Платные операции (`src/core/budget.ts`)

- Общий выключатель `PAID_OPERATIONS_ALLOWED=false`. При `true` каждый вызов ещё требует явного `--allow-paid`.
- Лимиты: 5 ₽ на операцию, 50 ₽ в день, 300 ₽ в месяц.
- **Резерв до отправки.** Максимальная оценка стоимости записывается в журнал под межпроцессной блокировкой.
  Два параллельных запуска не могут потратить один и тот же остаток.
- **Неопределённый исход** (таймаут, обрыв, 5xx): сумма резерва остаётся занятой, пока вы не сверите её с
  биллингом (`costs:resolve`). Отказ API с кодом 4xx освобождает резерв.
- **Перезапуск:** незавершённые резервы восстанавливаются из журнала и продолжают учитываться.
- **Повтор того же материала** (тот же текст озвучки или тот же запрос к OpenAI/Tavily) блокируется, пока
  предыдущий выполняется, а после оплаты — без явного `allowDuplicate`. Одинаковая озвучка берётся из кеша бесплатно.
- **Факт дороже резерва** (более чем на 10%), выше лимита операции или сверх дневного/месячного лимита —
  срабатывает **аварийный стоп** всех платных операций до `budget:unlock --confirm`.
- Платные POST-запросы автоматически не повторяются.

### Тарификация SpeechKit

По [официальному прайсу](https://aistudio.yandex.ru/ru/docs/speechkit/pricing): модель livetts в API v3 стоит
**0,25 ₽ за единицу тарификации**. Единица — блок до 250 символов, считается **в каждом запросе отдельно**,
с округлением вверх:

| Текст запроса | Единиц | Стоимость |
|---|---|---|
| 1–250 символов | 1 | 0,25 ₽ |
| 251–500 символов | 2 | 0,50 ₽ |
| три запроса по 20 символов | 3 | 0,75 ₽ |

Поэтому длинный текст делится по предложениям (затем по частям предложения и словам), а фрагменты плотно
упаковываются до 250 символов. Каждый фрагмент — отдельный запрос со своим резервом и стоимостью, затем аудио
склеивается через FFmpeg. Перед началом проверяется, что вся озвучка помещается в дневной и месячный лимит.
Если не помещается, не отправляется ни один запрос.

Целевая себестоимость ролика до 5 ₽ — гипотеза. Пример: 20-секундный ролик ≈ 3 реплики ≈ 0,75 ₽ за озвучку.

### Telegram

Административные действия доступны только ID из `TELEGRAM_OWNER_ID`. Отправка сообщений выключена
(`TELEGRAM_SEND_ENABLED=false`), а при включении возможна только владельцу. Мастер не меняет настройки бота:
webhook и список `allowed_updates` он не трогает.

## Известные ограничения

Подробно — в [`docs/CF-01-REPORT.md`](docs/CF-01-REPORT.md). Главное:

- **YouTube, OAuth в режиме Testing:** refresh token действует 7 дней. За сутки до истечения `doctor`/`check`
  предупредят, после истечения попросят снова выполнить `npm run youtube:auth`.
- **YouTube, непроверенный API-проект:** по журналу изменений Google от 02.11.2026 видео, загруженные такими
  проектами, больше не ограничиваются исключительно приватным режимом
  ([revision history](https://developers.google.com/youtube/data/revision_history),
  [videos.insert](https://developers.google.com/youtube/data/reference/rest/v3/videos/insert),
  [quota & compliance audits](https://developers.google.com/youtube/data/guides/quota_and_compliance_audits)).
  Квоты и аудит соответствия по-прежнему актуальны. На CF-01 загрузка запрещена.
- **Instagram:** приложение Meta в режиме разработки, компания не верифицирована. Реклама на площадке запрещена политикой проекта.
- Тарифы OpenAI/Tavily и курс USD/RUB вводит владелец. Без них платные операции этих сервисов заблокированы.
