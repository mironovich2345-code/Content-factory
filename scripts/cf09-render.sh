#!/bin/sh
# CF-09.4: одна команда — обработать пакет cf09-scenes-*.tgz, полученный из Telegram, в одноразовом контейнере:
# без сети, без секретов, корневая ФС только для чтения, лимиты ресурсов. Результат: <каталог>/out/cf09-frames-….tgz
# (отправьте его боту) и, на итоговом этапе, MP4.
#   sh scripts/cf09-render.sh /путь/cf09-scenes-p34-v1-stills.tgz [образ]
set -eu
PKG=${1:?Использование: cf09-render.sh <cf09-scenes-….tgz> [образ]}
IMAGE=${2:-cf-exec}
[ -f "$PKG" ] || { echo "нет файла $PKG" >&2; exit 2; }
case "$(basename "$PKG")" in cf09-scenes-p[0-9]*.tgz) ;; *) echo "имя должно быть cf09-scenes-pNN-vN-stills|final.tgz" >&2; exit 2;; esac
docker image inspect "$IMAGE" >/dev/null 2>&1 || docker build -t "$IMAGE" "$(dirname "$0")/.."
WORK=$(mktemp -d)
mkdir -p "$WORK/out" && chmod 777 "$WORK/out"
cp "$PKG" "$WORK/in.tgz" && chmod 644 "$WORK/in.tgz"
docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --memory 3g --cpus 2 --pids-limit 512 --tmpfs /tmp:rw,size=1g --user 10001:10001 \
  -e CF09_EXECUTOR_CONTAINER=1 -e HOME=/tmp -e REMOTION_BROWSER_EXECUTABLE=/usr/bin/chromium \
  -v "$WORK/in.tgz:/work/in.tgz:ro" -v "$WORK/out:/work/out" \
  --entrypoint node "$IMAGE" /app/dist/gptnative/executor.js /work/in.tgz /work/out
DEST="$(dirname "$PKG")/cf09-out-$(basename "$PKG" .tgz)"
mkdir -p "$DEST" && cp -r "$WORK/out/." "$DEST/" && rm -rf "$WORK"
echo "Результат: $DEST (файл cf09-frames-….tgz отправьте боту)"
