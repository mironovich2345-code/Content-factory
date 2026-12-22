"""Поиск «рассыпанных» кадров (сбой растеризации: кадр повторён плитками). tiles.py <видео>"""
import subprocess, sys
import numpy as np
W, H = 270, 480
p = subprocess.run(['ffmpeg', '-v', 'error', '-i', sys.argv[1], '-vf', f'scale={W}:{H}', '-pix_fmt', 'gray', '-f', 'rawvideo', '-'], capture_output=True).stdout
v = np.frombuffer(p, np.uint8).reshape(-1, H, W).astype(np.float32)
bad = []
for i, f in enumerate(v):
    if f.std() < 12: continue
    for s in range(40, 200):
        d = np.abs(f[s:] - f[:-s]).mean()
        if d < f.std() * 0.12 and np.abs(np.diff(f, axis=0)).mean() > 0.5:
            bad.append((i, s)); break
print(sys.argv[1], len(v), 'кадров, сбойных:', bad)
sys.exit(1 if bad else 0)
