#!/bin/sh
# Общая подготовка окружения выполнения (подключается из entrypoint.sh и cf).
#
# Chromium (Remotion) на Railway падал с «chrome_crashpad_handler: --database is required»:
# у пользователя app не было записываемого HOME. Исправление, подтверждённое пилотом:
#   HOME=/data/tmp, XDG_CONFIG_HOME=/data/tmp/chromium-config, XDG_CACHE_HOME=/data/tmp/chromium-cache
# Значения, уже заданные в Railway Variables, не перезаписываются.

DATA_DIR="${CF_DATA_DIR:-${RAILWAY_VOLUME_MOUNT_PATH:-/app/data}}"
# HOME всегда указывает в записываемый каталог данных (системный HOME root/app не годится для Chromium).
export HOME="${CF_RUNTIME_HOME:-$DATA_DIR/tmp}"
export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/chromium-config}"
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-$HOME/chromium-cache}"

cf_prepare_dirs() {
  # Вызывается от root: создаёт каталоги и передаёт их пользователю app (без рекурсии по тому).
  mkdir -p "$DATA_DIR"
  chown app:app "$DATA_DIR"
  for d in ledger cache cache/tts oauth secrets reports tmp; do
    mkdir -p "$DATA_DIR/$d" && chown app:app "$DATA_DIR/$d"
  done
  for d in "$HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"; do
    mkdir -p "$d" && chown app:app "$d"
  done
  # Кеш webpack: node_modules/.cache → /tmp/cf-webpack-cache (только этот каталог доступен app на запись)
  mkdir -p /tmp/cf-webpack-cache && chown app:app /tmp/cf-webpack-cache
}
