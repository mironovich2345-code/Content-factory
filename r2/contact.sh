#!/usr/bin/env bash
set -eu
# Extract from the encoded 30 fps clip. 4 columns, 2 rows.
ffmpeg -v error -y -i "$1" -vf "select='eq(n,30)+eq(n,49)+eq(n,96)+eq(n,125)+eq(n,162)+eq(n,206)+eq(n,311)+eq(n,370)',scale=405:720:flags=lanczos,tile=4x2:padding=10:margin=10:color=0x111020" -frames:v 1 "$2"
