# syntax=docker/dockerfile:1
# AI CONTENT FACTORY — образ для Railway: Node.js 22, Python 3.13 + yandex-ai-studio-sdk,
# FFmpeg, Chromium, Remotion. Сборка воспроизводима: npm ci по package-lock.json,
# pip по полностью зафиксированному python/requirements.lock.
# Базовый образ закреплён по digest (обновлять осознанно, ради исправлений безопасности).

ARG NODE_IMAGE=node:22-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6

# ---------- 1. Сборка TypeScript ----------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV CI=true
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY public ./public
RUN npm run build \
 # Бандл Remotion собирается здесь, а не на сервере во время рендера (CF-03.1.1)
 && node dist/video/prebundle.js /app/remotion-bundle

# ---------- 2. Только production-зависимости Node ----------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
ENV CI=true
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# ---------- 3. Итоговый образ ----------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=8080 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHON_BIN=/app/python/.venv/bin/python \
    REMOTION_BROWSER_EXECUTABLE=/usr/bin/chromium \
    REMOTION_BUNDLE_DIR=/app/remotion-bundle \
    PATH=/app/bin:$PATH

# Системные пакеты: Python для SDK, FFmpeg, Chromium для Remotion, шрифты с кириллицей,
# tini (PID 1, проброс SIGTERM), util-linux (setpriv — понижение прав).
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      python3 python3-venv ffmpeg chromium fonts-dejavu-core fonts-noto-core \
      tesseract-ocr tesseract-ocr-rus \
      tini util-linux ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system --gid 10001 app \
 && useradd --system --uid 10001 --gid app --home-dir /app --shell /usr/sbin/nologin app

WORKDIR /app

# Python-окружение SpeechKit SDK (версии зафиксированы полностью, включая транзитивные)
COPY python/requirements.lock python/requirements.txt ./python/
RUN python3 -m venv /app/python/.venv \
 && /app/python/.venv/bin/pip install --no-cache-dir --disable-pip-version-check -r python/requirements.lock \
 && /app/python/.venv/bin/python -c "import yandex_ai_studio_sdk"

COPY --from=deps /app/node_modules ./node_modules
# Кеш webpack (Remotion) — символическая ссылка на отдельный записываемый каталог (создаёт entrypoint).
# node_modules остаётся только для чтения пользователю app.
RUN ln -s /tmp/cf-webpack-cache /app/node_modules/.cache
COPY --from=build /app/dist ./dist
COPY --from=build /app/remotion-bundle ./remotion-bundle
COPY package.json package-lock.json tsconfig.json ./
# Исходники видео нужны Remotion-бандлеру во время рендера
COPY src ./src
# Встроенные шрифты (Montserrat, OFL) с кириллицей для рендера
COPY public ./public
COPY python/speechkit_worker.py ./python/
COPY schemas ./schemas
COPY examples ./examples
# Эталон рендера для автоматической сверки видео с сервера (CF-03.1)
COPY reference ./reference
# CF-09: экспериментальные компоненты. Песочница использует util-linux (unshare, setpriv, prlimit), coreutils timeout,
# python3 (поднятие loopback) и скомпилированный дочерний рендер dist/gptnative/renderChild.js (tsx в образе нет).
# Привилегии процесса сервиса НЕ повышаются: если unshare недоступен, платный запуск откажется стартовать.
RUN unshare --version >/dev/null && setpriv --version >/dev/null && prlimit --version >/dev/null \
 && timeout --version >/dev/null && test -f dist/gptnative/renderChild.js && test -f dist/gptnative/executor.js
COPY docker/entrypoint.sh docker/runtime-env.sh docker/cf ./bin/
RUN chmod 0755 ./bin/entrypoint.sh ./bin/runtime-env.sh ./bin/cf \
 && mkdir -p /app/data && chown app:app /app/data

EXPOSE 8080
# Railway использует healthcheckPath из railway.json; HEALTHCHECK — для локального Docker.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# HOME/XDG для Chromium (crashpad) задаёт docker/runtime-env.sh: <каталог данных>/tmp, доступно app на запись.
ENTRYPOINT ["/usr/bin/tini", "--", "/app/bin/entrypoint.sh"]
CMD ["node", "dist/server/main.js"]
