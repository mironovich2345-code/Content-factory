"""Декодирование/кодирование изображений для импорта ассетов (PIL): PNG, WebP, JPEG <-> сырой RGBA.
   decode <in> <out.rgba> [maxH]  -> печатает "w h"
   encode <in.rgba> <w> <h> <out.png>
"""
import sys
from PIL import Image

Image.MAX_IMAGE_PIXELS = 40_000_000  # защита от «бомб» распаковки

def main() -> None:
    cmd = sys.argv[1]
    if cmd == "decode":
        im = Image.open(sys.argv[2])
        im = im.convert("RGBA")
        if len(sys.argv) > 4 and im.height > int(sys.argv[4]):  # уменьшенная копия для анализа
            k = int(sys.argv[4]) / im.height
            im = im.resize((max(1, round(im.width * k)), int(sys.argv[4])), Image.LANCZOS)
        open(sys.argv[3], "wb").write(im.tobytes())
        print(im.width, im.height)
    elif cmd == "encode":
        w, h = int(sys.argv[3]), int(sys.argv[4])
        Image.frombytes("RGBA", (w, h), open(sys.argv[2], "rb").read()).save(sys.argv[5], optimize=True)
    else:
        raise SystemExit("decode|encode")

main()
