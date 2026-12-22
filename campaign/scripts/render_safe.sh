#!/usr/bin/env bash
# Рендер ролика четырьмя независимыми браузерами по одной вкладке, склейка без перекодирования и проверка на «плитки».
# render_safe.sh R1 [R3 …]
set -euo pipefail
cd "$(dirname "$0")/../.."
for R in "$@"; do
  r=${R,,}; d=campaign/out/$r; rm -f $d/range_*.mp4
  n=$(python3 -c "import json,math;print(math.ceil(json.load(open('campaign/data/$r.timeline.json'))['duration']*30))")
  for k in 0 1 2 3; do npx tsx campaign/scripts/render.ts $R --range $((n*k/4))-$((n*(k+1)/4-1)) >$d/part$k.log 2>&1 & done; wait
  ls $d/range_*.mp4 | sed "s#.*/#file '#;s#\$#'#" > $d/parts.txt
  ffmpeg -y -v error -f concat -i $d/parts.txt -c copy $d/video.mp4
  python3 campaign/scripts/tiles.py $d/video.mp4
done
