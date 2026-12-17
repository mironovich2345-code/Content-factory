#!/usr/bin/env bash
set -eu
# Six actual frames from each 14-second film, in chronological order.
ffmpeg -v error -y -i "$1" -vf "select='eq(n,62)+eq(n,125)+eq(n,197)+eq(n,257)+eq(n,324)+eq(n,396)',scale=405:720:flags=lanczos,tile=3x2:padding=10:margin=10:color=0x393842" -frames:v 1 "$2"
