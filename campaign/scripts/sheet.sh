#!/usr/bin/env bash
# Лист кадров без полного рендера: sheet.sh R7 0.5,1.2,… → campaign/out/r7/sheet.png
set -euo pipefail
cd "$(dirname "$0")/../.."
r=${1,,}; rm -rf campaign/out/$r/stills; npx tsx campaign/scripts/render.ts $1 --stills $2 >/dev/null 2>/tmp/sheet_$r.err || { tail -5 /tmp/sheet_$r.err; exit 1; }
python3 - $r <<'P'
import glob,sys
from PIL import Image,ImageDraw
r=sys.argv[1];fs=sorted(glob.glob(f'campaign/out/{r}/stills/*.png'));C=7
im=Image.new('RGB',(C*290,((len(fs)+C-1)//C)*516));d=ImageDraw.Draw(im)
for i,f in enumerate(fs):
    x,y=i%C*290,i//C*516;im.paste(Image.open(f).convert('RGB').resize((288,512)),(x,y));d.text((x+4,y+4),f'{int(f[-8:-4])/30:.2f}',fill='yellow')
im.save(f'campaign/out/{r}/sheet.png')
P
