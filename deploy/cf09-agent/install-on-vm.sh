#!/usr/bin/env bash
# CF-09.7.1: единый идемпотентный установщик агента исполнителя. Запускать на VM под root:
#   UPDATE_SHA=<sha> bash /opt/content-factory/deploy/cf09-agent/install-on-vm.sh
# НЕ переустанавливает готовое (Rootless Docker, образ cf-exec, существующий /etc/cf09-agent.env), НЕ включает обмен и НЕ запускает агентов.
# Секретов не читает и не печатает. Журнал: /var/log/cf09-install.log
set -Eeuo pipefail
REPO=/opt/content-factory; AGENT_USER=cfagent; AGENT_UID=1000
IMAGE=${CF09_EXEC_IMAGE:-cf-exec}; NODE_MAJOR=22
ENVF=/etc/cf09-agent.env; SOCK=/run/user/$AGENT_UID/docker.sock
exec > >(tee -a /var/log/cf09-install.log) 2>&1
step() { printf '\n== %s\n' "$*"; }
ok() { printf 'OK   %s\n' "$*"; }
die() { printf 'FAIL %s\n' "$*" >&2; exit 1; }
as_agent() { runuser -u "$AGENT_USER" -- env DOCKER_HOST="unix://$SOCK" XDG_RUNTIME_DIR="/run/user/$AGENT_UID" HOME="$(getent passwd $AGENT_USER | cut -d: -f6)" PATH="/usr/local/bin:/usr/bin:/bin" "$@"; }

step "1. Проверка среды"
[ "$(id -u)" = 0 ] || die "запустите под root"
[ -d "$REPO/.git" ] || die "нет репозитория $REPO"
[ "$(id -u $AGENT_USER)" = "$AGENT_UID" ] || die "пользователь $AGENT_USER должен иметь UID $AGENT_UID"
ok "ОС: $(. /etc/os-release; echo "$PRETTY_NAME"), CPU $(nproc), RAM $(free -m | awk '/Mem:/{print $2}') МБ, свободно на / $(df -BM --output=avail / | tail -1 | tr -d ' ')"

step "2. Код: нужная версия (без изменения рабочих файлов клиента)"
cd "$REPO"
# владелец каталога может отличаться от root/cfagent: git не должен падать с «dubious ownership»
git config --system --get-all safe.directory | grep -qxF "$REPO" || git config --system --add safe.directory "$REPO"
if [ -n "${UPDATE_SHA:-}" ] && [ "$(git rev-parse HEAD)" != "$UPDATE_SHA" ]; then
  git fetch --quiet origin experiment/cf09-gpt-native && git checkout --quiet "$UPDATE_SHA"
  chown -R "$AGENT_USER": "$REPO"
fi
ok "HEAD $(git rev-parse HEAD)"
[ -z "$(git status --porcelain --untracked-files=no)" ] || die "в $REPO есть локальные изменения отслеживаемых файлов — остановка"

step "3. Rootless Docker и образ (только проверка, ничего не переустанавливается)"
loginctl enable-linger "$AGENT_USER" 2>/dev/null || true
[ -S "$SOCK" ] || die "нет сокета $SOCK (запущен ли docker.service пользователя $AGENT_USER?)"
as_agent docker info --format '{{.Rootless}}' 2>/dev/null | grep -q true || as_agent docker info 2>&1 | grep -qi rootless || die "Docker под $AGENT_USER не rootless или недоступен"
as_agent docker image inspect "$IMAGE" >/dev/null 2>&1 || die "образ $IMAGE не найден под $AGENT_USER (соберите его вручную; здесь он не пересобирается)"
ok "rootless Docker работает, образ $IMAGE найден ($(as_agent docker image inspect "$IMAGE" --format '{{.Id}}' | cut -c1-19))"

step "4. Node.js $NODE_MAJOR"
if command -v node >/dev/null && [ "$(node -p 'process.versions.node.split(".")[0]')" = "$NODE_MAJOR" ]; then ok "Node $(node -v) уже установлен"; else
  command -v curl >/dev/null || die "нужен curl"
  case "$(uname -m)" in x86_64) A=x64;; aarch64) A=arm64;; *) die "архитектура $(uname -m) не поддержана";; esac
  BASE=https://nodejs.org/dist/latest-v$NODE_MAJOR.x; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
  curl -fsSL "$BASE/SHASUMS256.txt" -o "$T/SUMS"
  F=$(grep -o "node-v[0-9.]*-linux-$A\.tar\.xz" "$T/SUMS" | head -1); [ -n "$F" ] || die "не найден архив Node для $A"
  curl -fsSL "$BASE/$F" -o "$T/$F"
  (cd "$T" && grep " $F\$" SUMS | sha256sum -c -) || die "контрольная сумма Node не совпала"
  tar -xJf "$T/$F" -C /usr/local --strip-components=1 --no-same-owner
  ok "установлен Node $(node -v) (контрольная сумма проверена)"
fi
# systemd-юнит запускает /usr/bin/node
if [ ! -x /usr/bin/node ]; then ln -s "$(command -v node)" /usr/bin/node; fi
[ "$(/usr/bin/node -p 'process.versions.node.split(".")[0]')" = "$NODE_MAJOR" ] || die "/usr/bin/node не Node $NODE_MAJOR"
ok "/usr/bin/node → $(/usr/bin/node -v)"

step "5. Сборка агента"
HEADSHA=$(git rev-parse HEAD)
if [ -f dist/gptnative/agent.js ] && [ "$(cat dist/.built-sha 2>/dev/null)" = "$HEADSHA" ]; then ok "dist уже собран для $HEADSHA"; else
  as_agent bash -c "cd $REPO && npm ci --no-audit --no-fund && npm run build && echo $HEADSHA > dist/.built-sha"
  ok "собрано: dist/gptnative/agent.js"
fi
[ -f dist/gptnative/agent.js ] || die "dist/gptnative/agent.js не создан"

step "6. Файл окружения агента (существующий не перезаписывается)"
if [ -s "$ENVF" ]; then ok "$ENVF уже есть — не тронут"; else
  umask 077
  cat > "$ENVF" <<EOT
DOCKER_HOST=unix://$SOCK
XDG_RUNTIME_DIR=/run/user/$AGENT_UID
CF09_EXEC_IMAGE=$IMAGE
CF09_EXEC_URL=
CF09_EXEC_TOKEN=
EOT
  chown "$AGENT_USER": "$ENVF"; chmod 600 "$ENVF"
  ok "создан шаблон $ENVF (URL и токен пустые; токен вносит scripts/cf09-issue-token.sh)"
fi
[ "$(stat -c %a "$ENVF")" = 600 ] || chmod 600 "$ENVF"

step "7. systemd: два слота (установлены, НЕ включены и НЕ запущены)"
install -m 0644 "$REPO/deploy/cf09-agent/cf09-agent@.service" /etc/systemd/system/cf09-agent@.service
systemctl daemon-reload
systemd-analyze verify /etc/systemd/system/cf09-agent@.service 2>&1 | grep -v "^$" || true
ok "шаблон cf09-agent@.service установлен; экземпляры @1 и @2 не запущены (обмен выключен)"

step "8. Реальный локальный рендер и очистка (без Railway, без сети в контейнере)"
BEFORE=$(find /tmp -maxdepth 1 -name 'cf09-agent-*' | wc -l)
OUT=$(as_agent bash -c "cd $REPO && node dist/gptnative/agent.js --selftest deploy/cf09-agent/selftest/cf09-scenes-p0-luna-v1-stills.tgz" 2>&1) || { echo "$OUT"; die "самопроверка рендера не пройдена"; }
echo "$OUT"
echo "$OUT" | grep -q CLEANUP_OK || die "нет подтверждения очистки"
AFTER=$(find /tmp -maxdepth 1 -name 'cf09-agent-*' | wc -l)
[ "$AFTER" -le "$BEFORE" ] || die "остались временные каталоги: $(find /tmp -maxdepth 1 -name 'cf09-agent-*')"
ok "рендер выполнен, временные каталоги убраны (было $BEFORE, стало $AFTER)"

step "ИТОГ"
echo "INSTALL_OK  sha=$HEADSHA  node=$(node -v)  image=$IMAGE"
echo "Дальше (после согласования): выпуск токена scripts/cf09-issue-token.sh, затем systemctl enable --now cf09-agent@1 cf09-agent@2"
