"""Декодирование/кодирование изображений для импорта ассетов (PIL): PNG, WebP, JPEG <-> сырой RGBA.
   decode <in> <out.rgba> [maxH]  -> печатает "w h"
   encode <in.rgba> <w> <h> <out.png>
   register <template> <x0,y0,x1,y1> <target> <smin> <smax> [rotMax]
       -> JSON {s, rot, x, y, score}: где в target находится центр рамки template (масштаб s, поворот rot°)
"""
import json
import sys
import numpy as np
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
    elif cmd == "register":
        x0, y0, x1, y1 = (int(v) for v in sys.argv[3].split(","))
        rmax = float(sys.argv[7]) if len(sys.argv) > 7 else 12.0
        print(json.dumps(register(Image.open(sys.argv[2]).convert("RGBA").crop((x0, y0, x1 + 1, y1 + 1)),
                                  Image.open(sys.argv[4]).convert("RGBA"), float(sys.argv[5]), float(sys.argv[6]), rmax)))
    else:
        raise SystemExit("decode|encode|register")


def _flat(im: Image.Image, bg: int = 128) -> np.ndarray:
    a = np.asarray(im, dtype=np.float32) / 255.0
    return a[:, :, :3] * a[:, :, 3:4] + (bg / 255.0) * (1 - a[:, :, 3:4])


def _ncc(target: np.ndarray, tpl: Image.Image):
    """Маскированная нормированная взаимная корреляция (FFT) по трём каналам: карта сходства для всех сдвигов."""
    th, tw = tpl.height, tpl.width
    H, W = target.shape[0] + th, target.shape[1] + tw
    T = _flat(tpl); M = (np.asarray(tpl)[:, :, 3] > 128).astype(np.float32)
    n = M.sum()
    if n < 50:
        return None
    pad = np.full((H, W, 3), 0.5, np.float32); pad[: target.shape[0], : target.shape[1]] = target
    fM = np.conj(np.fft.rfft2(M, (H, W)))
    num = 0.0; vI = 0.0; vT = 0.0
    for c in range(3):
        I = pad[:, :, c]; Tc = T[:, :, c] * M
        fI = np.fft.rfft2(I); fI2 = np.fft.rfft2(I * I)
        sI = np.fft.irfft2(fI * fM, (H, W)); sI2 = np.fft.irfft2(fI2 * fM, (H, W))
        sIT = np.fft.irfft2(fI * np.conj(np.fft.rfft2(Tc, (H, W))), (H, W))
        sT = Tc.sum(); sT2 = (Tc * Tc).sum()
        num = num + sIT - sI * sT / n; vI = vI + sI2 - sI * sI / n; vT = vT + sT2 - sT * sT / n
    r = num / np.sqrt(np.maximum(vI, 1e-6) * max(vT, 1e-6))
    r = r[: target.shape[0] - th + 1, : target.shape[1] - tw + 1] if target.shape[0] >= th and target.shape[1] >= tw else r[:1, :1] * 0 - 1
    return r


def _search(tpl: Image.Image, target: Image.Image, f: float, scales, rots, window=None):
    tg = target.resize((max(1, round(target.width * f)), max(1, round(target.height * f))), Image.LANCZOS)
    arr = _flat(tg); best = None
    for s in scales:
        base = tpl.resize((max(4, round(tpl.width * s * f)), max(4, round(tpl.height * s * f))), Image.LANCZOS)
        for rot in rots:
            t = base.rotate(rot, resample=Image.BICUBIC, expand=True)
            r = _ncc(arr, t)
            if r is None:
                continue
            if window is not None:  # ограничение области поиска (уточнение около грубого ответа)
                cx, cy, rad = window
                yy, xx = np.mgrid[0 : r.shape[0], 0 : r.shape[1]]
                d = np.hypot(xx + t.width / 2 - cx * f, yy + t.height / 2 - cy * f)
                r = np.where(d <= rad * f, r, -1)
            i = int(np.argmax(r)); y, x = divmod(i, r.shape[1])
            if best is None or r[y, x] > best[0]:
                best = (float(r[y, x]), s, rot, (x + t.width / 2) / f, (y + t.height / 2) / f)
    return best


def register(tpl: Image.Image, target: Image.Image, smin: float, smax: float, rmax: float) -> dict:
    f1 = min(1.0, 220.0 / target.height)
    n = max(3, int(round((smax - smin) / 0.05)) + 1)
    scales = [smin + (smax - smin) * i / (n - 1) for i in range(n)]
    rots = [r for r in np.arange(-rmax, rmax + 0.01, 4.0)] if rmax > 0 else [0.0]
    sc, s, rot, x, y = _search(tpl, target, f1, scales, rots)
    f2 = min(1.0, 640.0 / target.height)
    fine_s = [s + d for d in np.arange(-0.05, 0.051, 0.0125)]
    fine_r = [rot + d for d in np.arange(-3, 3.01, 1.0)] if rmax > 0 else [0.0]
    sc, s, rot, x, y = _search(tpl, target, f2, fine_s, fine_r, (x, y, 30.0 / f1))
    return {"s": round(s, 4), "rot": round(float(rot), 2), "x": round(x, 1), "y": round(y, 1), "score": round(sc, 4)}

main()
