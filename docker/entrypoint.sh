#!/bin/sh
# Подготовка каталогов (Railway Volume монтируется от root) и запуск от пользователя app.
set -eu
. /app/bin/runtime-env.sh
if [ "$(id -u)" = "0" ]; then
  cf_prepare_dirs
  exec setpriv --reuid=app --regid=app --init-groups "$@"
fi
mkdir -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"
exec "$@"
