import glob, sys
from PIL import Image
d = sys.argv[1]
fs = sorted(glob.glob(f'{d}/stills/*.png'))
ims = [Image.open(f) for f in fs]
w, h = ims[0].size; s = 0.5; cols = 5; rows = (len(ims) + cols - 1) // cols
sheet = Image.new('RGB', (int(w * s) * cols, int(h * s) * rows))
for i, im in enumerate(ims):
    sheet.paste(im.resize((int(w * s), int(h * s))), ((i % cols) * int(w * s), (i // cols) * int(h * s)))
sheet.save(f'{d}/sheet.png')
