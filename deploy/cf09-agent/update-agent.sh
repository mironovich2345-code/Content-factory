#!/usr/bin/env bash
# CF-09.8.1: единая команда обновления агента на VDSina. Docker, Node.js, образ cf-exec, /etc/cf09-agent.env и токен НЕ трогаются.
#   bash /opt/content-factory/deploy/cf09-agent/update-agent.sh <sha>
# Что делает: fetch + checkout нужного SHA, npm ci/сборка только если SHA изменился, обновление systemd-юнита, перезапуск уже
# включённых слотов cf09-agent@N (остановленные остаются остановленными), проверка. Образ cf-exec НЕ пересобирается — если в SHA
# изменился executor/Dockerfile, добавьте REBUILD_IMAGE=1 (одна пересборка локально, без сети в контейнере).
set -Eeuo pipefail
SHA=${1:?укажите SHA коммита}
REPO=/opt/content-factory; AGENT_USER=cfagent; AGENT_UID=1000
SOCK=/run/user/$AGENT_UID/docker.sock; IMAGE=${CF09_EXEC_IMAGE:-cf-exec}
[[ "$SHA" =~ ^[0-9a-f]{7,40}$ ]] || { echo "FAIL: SHA должен быть шестнадцатеричным" >&2; exit 2; }
[ "$(id -u)" = 0 ] || { echo "FAIL: запустите под root" >&2; exit 1; }
as_agent() { runuser -u "$AGENT_USER" -- env DOCKER_HOST="unix://$SOCK" XDG_RUNTIME_DIR="/run/user/$AGENT_UID" HOME="$(getent passwd $AGENT_USER | cut -d: -f6)" PATH="/usr/local/bin:/usr/bin:/bin" "$@"; }
cd "$REPO"
git config --system --get-all safe.directory | grep -qxF "$REPO" || git config --system --add safe.directory "$REPO"
OLD=$(git rev-parse HEAD)
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "FAIL: в $REPO есть локальные изменения" >&2; exit 1; }
git fetch --quiet origin experiment/cf09-gpt-native
git checkout --quiet "$SHA"; NEW=$(git rev-parse HEAD)
chown -R "$AGENT_USER": "$REPO"
echo "SHA: ${OLD:0:12} → ${NEW:0:12}"
if [ "$OLD" != "$NEW" ] || [ ! -f dist/gptnative/agent.js ] || [ "$(cat dist/.built-sha 2>/dev/null)" != "$NEW" ]; then
  as_agent bash -c "cd $REPO && npm ci --no-audit --no-fund && npm run build && echo $NEW > dist/.built-sha"
fi
[ -f dist/gptnative/diagnose.js ] || { echo "FAIL: сборка не содержит diagnose.js" >&2; exit 1; }
if [ "${REBUILD_IMAGE:-0}" = 1 ]; then as_agent docker build -t "$IMAGE" "$REPO" ; fi
as_agent docker image inspect "$IMAGE" >/dev/null || { echo "FAIL: нет образа $IMAGE" >&2; exit 1; }
install -m 0644 deploy/cf09-agent/cf09-agent@.service /etc/systemd/system/cf09-agent@.service
systemctl daemon-reload
for n in 1 2; do
  if systemctl is-enabled --quiet "cf09-agent@$n" 2>/dev/null; then systemctl restart "cf09-agent@$n"; echo "перезапущен cf09-agent@$n"; else echo "cf09-agent@$n не включён — не трогаю"; fi
done
sleep 3
for n in 1 2; do systemctl is-enabled --quiet "cf09-agent@$n" 2>/dev/null && systemctl is-active "cf09-agent@$n" || true; done
echo "UPDATE_OK sha=$NEW  (подробности отказов контейнера: journalctl -u 'cf09-agent@*' -n 50; полные логи: /tmp/cf09-diag/)"
