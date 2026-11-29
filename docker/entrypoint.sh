#!/bin/sh
# Подготовка каталога данных (Railway Volume монтируется от root) и запуск от пользователя app.
set -eu
DATA_DIR="${CF_DATA_DIR:-${RAILWAY_VOLUME_MOUNT_PATH:-/app/data}}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  # Только корень тома и его служебные подкаталоги, без рекурсивного обхода всего тома.
  chown app:app "$DATA_DIR"
  for d in ledger cache cache/tts oauth secrets reports tmp; do
    mkdir -p "$DATA_DIR/$d" && chown app:app "$DATA_DIR/$d"
  done
  exec setpriv --reuid=app --regid=app --init-groups "$@"
fi
exec "$@"
