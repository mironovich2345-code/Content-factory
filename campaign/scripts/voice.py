"""Озвучка роликов по фразам (локальный RHVoice), склейка с паузами, тайминг слов и огибающая для рта.

python3 campaign/scripts/voice.py <reel> <out_dir>
"""
import json, re, subprocess, sys, wave
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
CFG = json.loads((ROOT / 'data' / 'voice.json').read_text())
SR = 48000
FPS = 30
VOW = set('аеёиоуыэюяАЕЁИОУЫЭЮЯ')


def tts(text: str, out: Path) -> np.ndarray:
    clean = re.sub(r'[«»]', '', text).replace(' —', ',').replace('—', ',')
    raw = out.with_suffix('.raw.wav')
    subprocess.run(['RHVoice-test', '-p', CFG['voice'], '-r', str(CFG['rate']), '-t', str(CFG['pitch']), '-o', str(raw)],
                   input=clean.encode(), check=True, capture_output=True)
    subprocess.run(['ffmpeg', '-y', '-v', 'error', '-i', str(raw), '-ac', '1', '-ar', str(SR), '-f', 's16le', str(out)], check=True)
    a = np.frombuffer(out.read_bytes(), dtype=np.int16).astype(np.float32) / 32768
    # обрезка тишины по краям
    win = SR // 100
    rms = np.sqrt(np.convolve(a * a, np.ones(win) / win, mode='same'))
    th = rms.max() * 0.03
    idx = np.where(rms > th)[0]
    a = a[max(0, idx[0] - win * 2): idx[-1] + win * 3]
    return a


def gaps(a: np.ndarray):
    win = SR // 100
    n = len(a) // win
    r = np.sqrt((a[: n * win].reshape(n, win) ** 2).mean(1))
    th = r.max() * 0.04
    out, s = [], None
    for i, v in enumerate(r):
        if v < th and s is None:
            s = i
        elif v >= th and s is not None:
            if i - s >= 7 and s > 5:
                out.append(((s + i) / 2 / 100, (i - s) / 100))
            s = None
    return out


def wweight(w: str) -> float:
    return sum(1 for c in w if c in VOW) + 0.12 * len(w) + 0.2


def words_in(text: str, t0: float, t1: float):
    ws = text.split()
    tot = sum(wweight(w) for w in ws)
    out, t = [], t0
    for w in ws:
        d = (t1 - t0) * wweight(w) / tot
        out.append({'w': w, 'start': round(t, 3), 'end': round(t + d, 3)})
        t += d
    return out


def main():
    reel, out_dir = sys.argv[1], Path(sys.argv[2])
    out_dir.mkdir(parents=True, exist_ok=True)
    tmp = out_dir / 'phr'
    tmp.mkdir(exist_ok=True)
    lead = CFG['lead']
    parts = [np.zeros(int(lead * SR), np.float32)]
    t = lead
    phrases, words = [], []
    for i, (text, pause) in enumerate(CFG['reels'][reel]):
        a = tts(text, tmp / f'{i:02d}.pcm')
        dur = len(a) / SR
        # внутренние паузы для разбиения на смысловые куски
        chunks = [c.strip() for c in re.split(r'(?<=[,—])\s+', text) if c.strip()]
        bounds = [0.0]
        g = sorted(gaps(a), key=lambda x: -x[1])[: len(chunks) - 1]
        if len(chunks) > 1 and len(g) == len(chunks) - 1:
            bounds += sorted(x[0] for x in g)
        else:
            tot = sum(sum(wweight(w) for w in c.split()) for c in chunks)
            acc = 0
            for c in chunks[:-1]:
                acc += sum(wweight(w) for w in c.split())
                bounds.append(dur * acc / tot)
        bounds.append(dur)
        for k, c in enumerate(chunks):
            words += [dict(x, p=i) for x in words_in(c, t + bounds[k], t + bounds[k + 1])]
        phrases.append({'i': i, 'text': text, 'start': round(t, 3), 'end': round(t + dur, 3)})
        parts.append(a)
        parts.append(np.zeros(int(pause * SR), np.float32))
        t += dur + pause
    v = np.concatenate(parts)
    v = v / (np.abs(v).max() + 1e-9) * 0.89
    with wave.open(str(out_dir / 'voice.wav'), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((v * 32767).astype(np.int16).tobytes())
    # огибающая по кадрам видео
    spf = SR // FPS
    n = len(v) // spf + 1
    pad = np.pad(v, (0, n * spf - len(v)))
    env = np.sqrt((pad.reshape(n, spf) ** 2).mean(1))
    env = np.clip(env / (np.percentile(env[env > 0.01], 95) + 1e-9), 0, 1)
    (out_dir / 'timeline.json').write_text(json.dumps({
        'reel': reel, 'duration': round(len(v) / SR, 3), 'phrases': phrases, 'words': words,
        'env': [round(float(x), 3) for x in env],
    }, ensure_ascii=False))
    print(reel, round(len(v) / SR, 2), 's,', len(words), 'слов')


if __name__ == '__main__':
    main()
