#!/usr/bin/env bash
# CF-09.7.4: локальная генерация токена исполнителя на VM. Токен остаётся только в /etc/cf09-agent.env (0600);
# в stdout печатается ТОЛЬКО SHA-256 (его кладут в Railway как CF09_EXEC_TOKEN_SHA256).
#   bash gen-token.sh [--rotate] [https://домен-railway]
# Без --rotate существующий токен не перезаписывается (печатается его SHA-256).
set -Eeuo pipefail
umask 077
F=${CF09_ENV_FILE:-/etc/cf09-agent.env}; OWNER=${CF09_OWNER:-cfagent}
ROTATE=0; URL=
for a in "$@"; do case "$a" in --rotate) ROTATE=1;; https://*) URL=$a;; *) echo "неизвестный аргумент" >&2; exit 2;; esac; done
[ -f "$F" ] || { echo "нет $F — сначала install-on-vm.sh" >&2; exit 4; }
[ -z "$URL" ] || [[ "$URL" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || { echo "URL должен быть вида https://домен" >&2; exit 2; }
CUR=$(grep -m1 '^CF09_EXEC_TOKEN=' "$F" | cut -d= -f2- || true)
if [ -n "$CUR" ] && [ "$ROTATE" = 0 ]; then
  echo "токен уже есть, не изменён (для замены: --rotate)" >&2
else
  CUR="cf9.$(head -c4 /dev/urandom | od -An -tx1 | tr -d ' \n').$(head -c32 /dev/urandom | base64 -w0 | tr '+/' '-_' | tr -d '=')"
  { grep -v '^CF09_EXEC_TOKEN=' "$F" || true; printf 'CF09_EXEC_TOKEN=%s\n' "$CUR"; } > "$F.new"
  if [ -n "$URL" ]; then { grep -v '^CF09_EXEC_URL=' "$F.new" || true; printf 'CF09_EXEC_URL=%s\n' "$URL"; } > "$F.new2"; mv "$F.new2" "$F.new"; fi
  chown "$OWNER:" "$F.new" 2>/dev/null || true; chmod 600 "$F.new"; mv "$F.new" "$F"
fi
printf '%s' "$CUR" | sha256sum | cut -d' ' -f1
