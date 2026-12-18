#!/usr/bin/env bash
# Сборка финальных MP4 (видео + сведённый звук) и автоматические проверки.
set -euo pipefail
cd "$(dirname "$0")/../.."
for r in ${@:-r1 r2 r3}; do
  d=campaign/out/$r
  ffmpeg -y -v error -i $d/video.mp4 -i $d/mix.wav -map 0:v -map 1:a -c:v copy -c:a aac -b:a 192k -ar 48000 -shortest -movflags +faststart $d/final.mp4
  echo "== $r"
  ffprobe -v error -show_entries stream=codec_name,width,height,r_frame_rate:format=duration,size -of compact=p=0:nk=1 $d/final.mp4
  echo "black:"; ffmpeg -hide_banner -i $d/final.mp4 -vf blackdetect=d=0.1:pix_th=0.06 -an -f null - 2>&1 | grep -c black_start || true
  echo "freeze>0.6s:"; ffmpeg -hide_banner -i $d/final.mp4 -vf freezedetect=n=0.002:d=0.6 -an -f null - 2>&1 | grep -E "freeze_(start|duration)" | tr "\n" " " || true; echo
  rm -rf $d/contact && mkdir -p $d/contact
  ffmpeg -v error -i $d/final.mp4 -vf "fps=2,scale=270:-1" $d/contact/%03d.png
  python3 - "$d" <<'P'
import glob, sys
from PIL import Image, ImageDraw
d = sys.argv[1]
fs = sorted(glob.glob(f'{d}/contact/*.png'))
ims = [Image.open(f) for f in fs]
w, h = ims[0].size; cols = 10; rows = (len(ims) + cols - 1) // cols
sheet = Image.new('RGB', (w * cols, h * rows), 'black')
dr = ImageDraw.Draw(sheet)
for i, im in enumerate(ims):
    x, y = (i % cols) * w, (i // cols) * h
    sheet.paste(im, (x, y)); dr.text((x + 6, y + 6), f'{i / 2:.1f}s', fill='yellow')
sheet.save(f'{d}/contact.png')
P
done
