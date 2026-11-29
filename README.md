# AI CONTENT FACTORY

Автоматизированное производство коротких анимационных роликов о бизнесе, карьере, работе, экономике и ИИ.
Главный герой — **Геннадий**: антропоморфный серый кот в чёрном костюме, белой рубашке и красном галстуке.

Целевой процесс: тренды → идеи → согласование → сценарий → раскадровка → озвучка → программная анимация →
монтаж → согласование в Telegram → публикация → аналитика.

> **Текущий этап: CF-01 — фундамент и интеграции.** Публикация запрещена в коде, платные запросы
> выключены, движка анимации пока нет (есть только технический smoke-тест Remotion).

---

## Содержание

1. [Что умеет CF-01](#что-умеет-cf-01)
2. [Структура проекта](#структура-проекта)
3. [Пошаговая установка на Windows](#пошаговая-установка-на-windows)
4. [Добавление секретов](#добавление-секретов-локально)
5. [Команды](#команды)
6. [Безопасность и экономика](#безопасность-и-экономика)
7. [Переменные окружения](#переменные-окружения)
8. [Известные ограничения](#известные-ограничения)

---

## Что умеет CF-01

| Модуль | Что сделано |
|---|---|
| `doctor` | Проверка окружения **без сети и без расходов**: Node, npm-пакеты, FFmpeg/ffprobe, Remotion, Python + SDK, Git-гигиена, наличие и формат ключей, флаги публикации, бюджет |
| `check` | **Реальные** read-only запросы к API (только бесплатные эндпоинты); явная пометка «реальный запрос» / «без сети» |
| Yandex SpeechKit | Адаптер через официальный `yandex-ai-studio-sdk` (Python): vasily / sales / MP3 / LUFS, таймаут, кеш одинаковых запросов, учёт стоимости |
| Instagram | Чтение профиля и квоты публикаций (Graph API v27.0). Публикация заблокирована |
| YouTube | OAuth через браузер (loopback 127.0.0.1 + PKCE), хранение refresh token, **проверка Channel ID**, чтение канала и Analytics. Загрузка заблокирована |
| Telegram | `getMe`, безопасное определение ID владельца, allowlist. Отправка сообщений выключена |
| OpenAI / Tavily | Независимые адаптеры; генерация/поиск только через контроль бюджета, без автоповторов POST |
| Расходы | Журнал операций (JSONL), лимиты на операцию/день/месяц, общий выключатель платных операций |
| Сценарий | JSON-схема мультфильма (`schemas/scenario.schema.json`) + валидатор, проверки маркировки рекламы (38-ФЗ) |

## Структура проекта

```
content-factory/
├─ src/
│  ├─ config/env.ts              # чтение .env, значения по умолчанию, флаги (всё опасное = false)
│  ├─ core/
│  │  ├─ http.ts                 # fetch с таймаутом и ограниченными повторами (POST — без повторов)
│  │  ├─ redact.ts, logger.ts    # маскирование секретов во всех выводах
│  │  ├─ ledger.ts               # журнал операций и расходов (data/ledger/operations.jsonl)
│  │  ├─ budget.ts               # BudgetGuard: разрешение на каждую платную операцию
│  │  ├─ cache.ts                # файловый кеш (озвучка)
│  │  └─ publishing.ts           # политика публикации (CF-01: запрещено в коде)
│  ├─ adapters/
│  │  ├─ speechkit/              # SpeechKit: адаптер + транспорт через Python SDK
│  │  ├─ youtube/                # OAuth, хранилище токена, защита канала, Data/Analytics API
│  │  ├─ instagram.ts, telegram.ts, openai.ts, tavily.ts, pricing.ts
│  ├─ schema/scenario.ts         # Zod-схема сценария (источник истины)
│  ├─ cli/                       # команды doctor, check, youtube:auth, telegram:whoami, costs, scenario:validate
│  └─ video/                     # Remotion smoke-композиция (не движок анимации)
├─ python/
│  ├─ speechkit_worker.py        # воркер синтеза через yandex-ai-studio-sdk
│  └─ requirements.txt
├─ schemas/scenario.schema.json  # сгенерированная JSON Schema (draft 2020-12)
├─ examples/scenario.example.json
├─ scripts/                      # генерация схемы, сканер секретов, smoke Remotion
├─ tests/                        # unit- и mock-тесты (vitest)
├─ docs/CF-01-REPORT.md          # отчёт по этапу CF-01
├─ secrets/                      # (создаётся вами, в .gitignore) OAuth JSON и токены
├─ data/                         # (в .gitignore) журнал расходов, кеш озвучки
└─ out/                          # (в .gitignore) результаты рендера
```

---

## Пошаговая установка на Windows

Все команды выполняются в **PowerShell** из папки проекта.

### 1. Установите программы (один раз)

Откройте PowerShell и выполните (или скачайте установщики с официальных сайтов):

```powershell
winget install OpenJS.NodeJS.LTS      # Node.js 22 LTS (нужно ≥ 20.11)
winget install Git.Git
winget install Python.Python.3.12     # Python 3.10+; при ручной установке отметьте «Add python.exe to PATH»
winget install Gyan.FFmpeg            # FFmpeg + ffprobe
```

**Закройте и заново откройте PowerShell**, затем проверьте:

```powershell
node -v; npm -v; git --version; py --version; ffmpeg -version
```

> Если PowerShell пишет, что выполнение скриптов `npm.ps1` запрещено, выполните один раз:
> `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` (или используйте `npm.cmd` вместо `npm`).

### 2. Получите код

```powershell
cd $HOME\Documents
git clone https://github.com/mironovich2345-code/content-factory.git
cd content-factory
git checkout claude/cf01-foundation-voydqn
```

### 3. Установите зависимости Node.js

```powershell
npm install
```

### 4. Python и SDK SpeechKit

```powershell
py -3.12 -m venv python\.venv
python\.venv\Scripts\python.exe -m pip install -r python\requirements.txt
```

Проект сам найдёт `python\.venv\Scripts\python.exe`. Другой путь можно задать в `.env` через `PYTHON_BIN`.

### 5. Создайте `.env`

```powershell
Copy-Item .env.example .env
notepad .env
```

Заполните значения по разделу [«Добавление секретов»](#добавление-секретов-локально). Сохраните файл.

### 6. Проверка окружения (без сети и без расходов)

```powershell
npm run doctor
```

Ожидаемо: все строки `[ OK ]` или `[ -- ]` (не настроено). `[FAIL]` нужно исправить.

### 7. Авторизация YouTube

1. Скачайте OAuth JSON клиента **«Content Factory YouTube»** (тип *Desktop app*) в Google Cloud Console →
   *APIs & Services → Credentials*.
2. Создайте папку `secrets` в корне проекта и сохраните файл как `secrets\youtube-oauth-client.json`.
3. Выполните:

   ```powershell
   npm run youtube:auth
   ```

4. Откроется браузер. Войдите тестовым пользователем. Если Google предложит выбрать канал или аккаунт бренда,
   выберите **Gena**. Приложение в режиме Testing покажет предупреждение «Google hasn't verified this app»:
   нажмите *Continue*.
5. Скрипт проверит ID канала. Если авторизован не `UCg2ZExnaILzh-tX7nOXObKw`, токен **не будет сохранён**,
   а операции записи будут запрещены.

Токен сохраняется в `secrets\youtube-token.json`. **В режиме Testing refresh token живёт около 7 дней**:
когда `check youtube` покажет `invalid_grant`, повторите шаг 3.

### 8. Определение Telegram ID владельца

1. Впишите в `.env` только `TELEGRAM_BOT_TOKEN`.
2. В Telegram откройте своего бота и отправьте ему `/start` из **личного** чата.
3. Выполните:

   ```powershell
   npm run telegram:whoami
   ```

   Бот ничего не отправляет. Команда покажет ID отправителей последних сообщений.
4. Сверьте имя и время со своим сообщением и впишите **свой** ID в `.env`: `TELEGRAM_OWNER_ID=123456789`.

### 9. Реальные проверки интеграций

```powershell
npm run check                    # все интеграции
npm run check -- telegram youtube
```

Все проверки — только чтение и бесплатные запросы:

| Интеграция | Запрос | Стоимость |
|---|---|---|
| Telegram | `getMe`, `getWebhookInfo` | бесплатно |
| Instagram | профиль + `content_publishing_limit` | бесплатно |
| YouTube | `channels.list?mine=true` (1 ед. квоты) + Analytics `reports` | бесплатно (квота) |
| OpenAI | `GET /v1/models` | бесплатно |
| Tavily | `GET /usage` | кредиты не расходуются |
| SpeechKit | только импорт SDK и наличие ключей | бесплатно; статус «не подтверждено» |

**SpeechKit:** у API синтеза нет бесплатного запроса для проверки ключа. Реальная проверка — платный синтез
одной фразы (~35 символов, доли копейки). Только после вашего решения:

```powershell
# в .env: PAID_OPERATIONS_ALLOWED=true и YANDEX_TTS_PRICE_RUB_PER_1M_CHARS=<тариф из прайса>
npm run check -- speechkit --paid-test
# после проверки верните PAID_OPERATIONS_ALLOWED=false
```

### 10. Проверка Remotion (рендер одного кадра)

```powershell
npm run remotion:smoke
```

При первом запуске Remotion скачает Chrome Headless Shell (бесплатно). Результат: `out\smoke\smoke-frame.png`.

---

## Добавление секретов локально

Секреты хранятся **только** в `.env` и `secrets\` на вашем компьютере. Обе папки/файла исключены из Git.
Не отправляйте ключи в чат, issue, PR и на скриншоты.

| Переменная | Где взять |
|---|---|
| `YANDEX_SPEECHKIT_API_KEY` | Yandex Cloud → сервисный аккаунт → API-ключ (уже создан вами) |
| `YANDEX_FOLDER_ID` | Yandex Cloud → ID каталога (вида `b1g…`) |
| `YANDEX_TTS_PRICE_RUB_PER_1M_CHARS` | Прайс SpeechKit (синтез, API v3), ₽ за 1 млн символов |
| `INSTAGRAM_ACCESS_TOKEN` | System User Access Token из Meta Business Settings (уже получен) |
| `TELEGRAM_BOT_TOKEN` | @BotFather → ваш бот → API Token |
| `TELEGRAM_OWNER_ID` | `npm run telegram:whoami` |
| `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_PRICE_*` | platform.openai.com → API keys; модель и тариф выбираете вы |
| `TAVILY_API_KEY`, `TAVILY_PRICE_USD_PER_CREDIT` | app.tavily.com |
| `USD_RUB_RATE` | Текущий курс (для пересчёта расходов OpenAI/Tavily) |
| `secrets\youtube-oauth-client.json` | Google Cloud Console → Credentials → OAuth client (Desktop) → Download JSON |

Рекомендации для Windows: держите проект в своём профиле (`C:\Users\<вы>\…`), включите BitLocker на диске.
Если ключ мог утечь, сразу отзовите и перевыпустите его.

## Команды

| Команда | Назначение |
|---|---|
| `npm run doctor` | диагностика без сети |
| `npm run check [-- <интеграции>]` | реальные read-only проверки |
| `npm run youtube:auth` | OAuth YouTube в браузере |
| `npm run telegram:whoami` | показать ID отправителей сообщений боту |
| `npm run costs` | сводка журнала расходов |
| `npm run scenario:validate -- <file>` | проверить сценарий и оценить стоимость озвучки |
| `npm run schema:generate` | пересобрать `schemas/scenario.schema.json` |
| `npm run remotion:smoke` | рендер тестового кадра |
| `npm run remotion:studio` | Remotion Studio (просмотр композиции) |
| `npm run lint` / `typecheck` / `test` | качество кода |
| `npm run secrets:scan` | поиск секретов в файлах Git и во всей истории |
| `npm run verify` | lint + typecheck + test + secrets:scan |

## Безопасность и экономика

**Публикация** защищена четырьмя уровнями (`src/core/publishing.ts`):

1. Этап проекта: на CF-01 публикация запрещена **в коде**, независимо от `.env`.
2. `PUBLISHING_ENABLED=true`.
3. Флаг платформы (`INSTAGRAM_PUBLISH_ENABLED`, `YOUTUBE_UPLOAD_ENABLED`).
4. Одобрение владельцем **конкретной версии** ролика: sha256 файла + Telegram ID из allowlist.

Для YouTube дополнительно: запись невозможна без подтверждения, что авторизован канал `YOUTUBE_CHANNEL_ID`.

**Платные операции** (`src/core/budget.ts`):

- общий выключатель `PAID_OPERATIONS_ALLOWED=false`;
- даже при `true` каждый вызов требует явного `--allow-paid` / `allowPaid: true`;
- лимиты на операцию, день и месяц (по умолчанию 5 / 50 / 300 ₽);
- если тариф не задан, стоимость неизвестна, и операция блокируется;
- платные POST-запросы не повторяются автоматически;
- одинаковые запросы озвучки берутся из кеша и не оплачиваются повторно;
- каждая операция пишется в `data/ledger/operations.jsonl`, включая заблокированные.

Целевая себестоимость ролика — до 5 ₽. Это гипотеза: она будет проверена на CF-02+ по журналу расходов.

**Telegram:** административные действия доступны только ID из `TELEGRAM_OWNER_ID`. Отправка сообщений
выключена (`TELEGRAM_SEND_ENABLED=false`) и даже при включении возможна только владельцу.

## Переменные окружения

Полный список с комментариями — в [`.env.example`](.env.example).

## Известные ограничения

Подробно — в [`docs/CF-01-REPORT.md`](docs/CF-01-REPORT.md). Главное:

- YouTube в режиме Testing: refresh token живёт около 7 дней. Видео, загруженные через API непроверенного
  проекта, Google блокирует в режиме «Приватный доступ» до прохождения аудита.
- Instagram: приложение Meta в режиме разработки, компания не верифицирована. Реклама в Instagram
  ограничена законодательством РФ; рекламные ролики требуют юридической проверки до публикации.
- Тарифы SpeechKit/OpenAI/Tavily не зашиты в код: их вводит владелец. Без тарифов платные операции заблокированы.
