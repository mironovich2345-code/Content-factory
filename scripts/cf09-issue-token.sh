#!/usr/bin/env bash
# CF-09.7.1: выпуск токена обмена и передача его на VM БЕЗ вывода токена в консоль, чат и журналы.
# Запускать на компьютере владельца, где есть Railway CLI (проект привязан: railway link) и SSH-доступ к VM:
#   VM=138.16.170.125 KEY=~/.ssh/content_factory bash scripts/cf09-issue-token.sh [CF09_EXEC_URL]
# Токен идёт по конвейеру: railway ssh → ssh stdin → файл /etc/cf09-agent.env (0600). На диске владельца не сохраняется.
# Предусловия: ветка с tokenCli развёрнута на Railway (сам выпуск обмен НЕ включает: CF09_EXEC_ENABLED остаётся выключенным).
set -Eeuo pipefail
VM=${VM:?задайте VM=адрес}; KEY=${KEY:-$HOME/.ssh/content_factory}; URL=${1:-}
command -v railway >/dev/null || { echo "нет Railway CLI" >&2; exit 2; }
railway ssh --help >/dev/null 2>&1 || { echo "Railway CLI без команды ssh: обновите CLI" >&2; exit 2; }
[ -z "$URL" ] || [[ "$URL" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || { echo "URL должен быть вида https://домен" >&2; exit 2; }
set +x
# Удалённый скрипт передаётся аргументом (base64), а stdin ssh остаётся занят токеном из конвейера.
REMOTE_B64=$(base64 -w0 <<'REMOTE'
set -Eeuo pipefail
umask 077
IFS= read -r T || true
[[ "$T" =~ ^cf9\.[0-9a-f]{8}\.[A-Za-z0-9_-]{20,}$ ]] || { echo "получен не токен обмена" >&2; exit 3; }
F=${CF09_ENV_FILE:-/etc/cf09-agent.env}
[ -f "$F" ] || { echo "нет $F — сначала install-on-vm.sh" >&2; exit 4; }
grep -v '^CF09_EXEC_TOKEN=' "$F" > "$F.new" || true
printf 'CF09_EXEC_TOKEN=%s\n' "$T" >> "$F.new"
if [ -n "${URL:-}" ]; then grep -v '^CF09_EXEC_URL=' "$F.new" > "$F.new2" || true; printf 'CF09_EXEC_URL=%s\n' "$URL" >> "$F.new2"; mv "$F.new2" "$F.new"; fi
chown "${CF09_OWNER:-cfagent}:" "$F.new"; chmod 600 "$F.new"; mv "$F.new" "$F"
REMOTE
)
SOURCE=${CF09_TOKEN_SOURCE:-"railway ssh -- node dist/gptnative/tokenCli.js issue --raw"}
SINK=${CF09_TOKEN_SINK:-"ssh -i $KEY -o IdentitiesOnly=yes root@$VM"}
set -o pipefail
$SOURCE 2>/dev/null | $SINK "URL='$URL' bash -c \"\$(echo $REMOTE_B64 | base64 -d)\"" >/dev/null
echo "Токен выпущен и записан на VM в /etc/cf09-agent.env (значение не выводилось). Агентов запускайте только после включения обмена на Railway."
