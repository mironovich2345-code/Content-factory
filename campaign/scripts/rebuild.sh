#!/usr/bin/env bash
# Пересборка трёх роликов с озвучкой SpeechKit, полученной штатным движком Content Factory.
# MP3 из Telegram кладутся в campaign/data/sk/ (имена rN_bK_<id>.mp3). Платных запросов этот скрипт не делает.
set -euo pipefail
cd "$(dirname "$0")/../.."
for r in r1 r2 r3; do
  mkdir -p campaign/out/$r
  SK_IMPORT_ONLY=1 python3 campaign/scripts/voice.py $r campaign/out/$r --engine speechkit
  cp campaign/out/$r/timeline.json campaign/data/$r.timeline.json
  python3 campaign/scripts/sound.py $r campaign/out/$r
done
npx tsx campaign/scripts/render.ts R1,R2,R3
npx tsx campaign/scripts/render.ts all --cover
bash campaign/scripts/finalize.sh r1 r2 r3
for r in r1 r2 r3; do
  n=$(ffprobe -v error -select_streams a -show_entries stream=index -of csv=p=0 campaign/out/$r/final.mp4 | wc -l)
  echo "$r: аудиодорожек $n"; [ "$n" = 1 ] || { echo "ошибка: ожидалась одна дорожка"; exit 1; }
done
