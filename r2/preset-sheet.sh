#!/usr/bin/env bash
set -eu
# Six actual frames from each 12-second film, in chronological order.
ffmpeg -v error -y -i "$1" -vf "select='eq(n,74)+eq(n,112)+eq(n,161)+eq(n,211)+eq(n,246)+eq(n,328)',scale=405:720:flags=lanczos,tile=3x2:padding=10:margin=10:color=0x393842" -frames:v 1 "$2"
