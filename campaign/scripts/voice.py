"""Озвучка роликов: Yandex SpeechKit v3 (LiveTTS) или локальный RHVoice; паузы, тайминг слов, огибающая для рта.

python3 campaign/scripts/voice.py <reel> <out_dir> [--engine speechkit|rhvoice|draft] [--max-rub N]

SpeechKit: текст ролика уходит блоками по ≤250 символов (1 единица тарификации = 0,25 ₽ на блок),
затем блок режется на фразы по паузам. Ответы кешируются в campaign/cache/sk, повтор не оплачивается.
Ключ: переменная YANDEX_SPEECHKIT_API_KEY или сетевой секрет окружения (заголовок добавляет прокси).
Ключ никогда не печатается и не пишется в файлы. Каждый платный запрос — строка в data/speechkit_spend.jsonl.
"""
import base64, hashlib, json, math, os, re, subprocess, sys, time, urllib.request, urllib.error, wave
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


SK_URL = 'https://tts.api.cloud.yandex.net/tts/v3/utteranceSynthesis'
SK_CACHE = ROOT / 'cache' / 'sk'
SPEND = ROOT / 'data' / 'speechkit_spend.jsonl'
RUB_PER_UNIT, CHARS_PER_UNIT, MAX_CHARS = 0.25, 250, 250
_spent = 0.0


def sk_text(text: str) -> str:
    return re.sub(r'\s+', ' ', text.replace('«', '').replace('»', '')).strip()


def sk_synth(text: str, max_rub: float) -> np.ndarray:
    global _spent
    sk = CFG['speechkit']
    body = {'text': text, 'model': sk['model'], 'hints': [{'voice': sk['voice']}] + ([{'role': sk['role']}] if sk.get('role') else []),
            'outputAudioSpec': {'rawAudio': {'audioEncoding': 'LINEAR16_PCM', 'sampleRateHertz': SR}},
            'loudnessNormalizationType': 'LUFS'}
    key = hashlib.sha256(json.dumps(body, ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:24]
    f = SK_CACHE / f'{key}.pcm'
    if f.exists():
        return np.frombuffer(f.read_bytes(), dtype=np.int16).astype(np.float32) / 32768
    units = math.ceil(len(text) / CHARS_PER_UNIT)
    cost = units * RUB_PER_UNIT
    if _spent + cost > max_rub + 1e-9:
        sys.exit(f'стоп: лимит {max_rub} ₽ на запуск исчерпан (потрачено {_spent:.2f} ₽)')
    hdr = {'Content-Type': 'application/json'}
    api_key = os.environ.get('YANDEX_SPEECHKIT_API_KEY')
    if api_key:
        hdr['Authorization'] = 'Api-Key ' + api_key
    if os.environ.get('YANDEX_FOLDER_ID'):
        hdr['x-folder-id'] = os.environ['YANDEX_FOLDER_ID']
    req = urllib.request.Request(SK_URL, data=json.dumps(body).encode(), headers=hdr, method='POST')
    try:
        raw = urllib.request.urlopen(req, timeout=90).read().decode()
    except urllib.error.HTTPError as e:
        msg = e.read().decode(errors='replace')[:300]
        sys.exit(f'SpeechKit HTTP {e.code}: {msg}')
    pcm = b''
    for line in raw.splitlines():
        line = line.strip()
        if not line:
            continue
        obj = json.loads(line)
        if 'error' in obj:
            sys.exit(f'SpeechKit: {obj["error"]}')
        ch = obj.get('result', obj).get('audioChunk', {}).get('data')
        if ch:
            pcm += base64.b64decode(ch)
    _spent += cost
    with SPEND.open('a') as w:
        w.write(json.dumps({'ts': time.strftime('%Y-%m-%dT%H:%M:%S'), 'chars': len(text), 'units': units, 'rub': cost,
                            'model': sk['model'], 'voice': sk['voice'], 'key': key}, ensure_ascii=False) + '\n')
    if not pcm:
        sys.exit('SpeechKit вернул пустое аудио')
    SK_CACHE.mkdir(parents=True, exist_ok=True)
    f.write_bytes(pcm)
    return np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768


SK_IMPORT = ROOT / 'data' / 'sk'


def sk_load_or_synth(text: str, max_rub: float) -> np.ndarray:
    """Сначала аудио, полученное штатным движком Content Factory (файлы *_<id>.mp3 в data/sk), иначе прямой запрос."""
    hits = sorted(SK_IMPORT.glob(f'*_{block_id(text)}.*')) if SK_IMPORT.exists() else []
    if hits:
        raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(hits[0]), '-ac', '1', '-ar', str(SR), '-f', 's16le', '-'],
                             check=True, capture_output=True).stdout
        return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768
    if os.environ.get('SK_IMPORT_ONLY'):
        sys.exit(f'нет файла озвучки для блока {block_id(text)}: {text[:60]}…')
    return sk_synth(text, max_rub)


def silence_runs(a: np.ndarray, min_ms=70):
    win = SR // 200  # 5 мс
    n = len(a) // win
    r = np.sqrt((a[: n * win].reshape(n, win) ** 2).mean(1))
    th = max(r.max() * 0.02, 1e-4)
    out, s = [], None
    for i, v in enumerate(r):
        if v < th and s is None:
            s = i
        elif v >= th and s is not None:
            if (i - s) * 5 >= min_ms and s > 0:
                out.append((s * win, i * win))
            s = None
    return out


def trim(a: np.ndarray) -> np.ndarray:
    win = SR // 100
    rms = np.sqrt(np.convolve(a * a, np.ones(win) / win, mode='same'))
    idx = np.where(rms > rms.max() * 0.02)[0]
    return a[max(0, idx[0] - win * 2): idx[-1] + win * 4]


def sk_blocks(texts):
    """Делит фразы на блоки ≤250 символов, разрывая только на концах предложений (для цельной интонации)."""
    blocks, cur, last_end = [], [], -1
    for i in range(len(texts)):
        cand = ' '.join(sk_text(texts[j]) for j in cur + [i])
        if cur and len(cand) > MAX_CHARS - 10:
            k = last_end if last_end >= cur[0] else cur[-1]
            blocks.append([j for j in cur if j <= k]); cur = [j for j in cur if j > k]
        cur.append(i)
        if re.search(r'[.?!]$', texts[i].strip()):
            last_end = i
    blocks.append(cur)
    return blocks


def block_text(texts, blk):
    return ' '.join(sk_text(texts[j]) for j in blk)


def block_id(text: str) -> str:
    return hashlib.sha1(text.encode()).hexdigest()[:10]


def sk_phrases(texts, max_rub, blocks=None):
    """Фразы ролика → блоки ≤250 символов → синтез → разрезание блока по паузам на фразы."""
    blocks = blocks or sk_blocks(texts)
    res = {}
    for blk in blocks:
        txt = block_text(texts, blk)
        a = sk_load_or_synth(txt, max_rub)
        a = trim(a)
        if len(blk) == 1:
            res[blk[0]] = (a, 0.0); continue
        runs = silence_runs(a, 40)
        lens = [len(sk_text(texts[j])) for j in blk]
        nb = len(blk) - 1
        ends = [k for k in range(nb) if re.search(r'[.?!]$', texts[blk[k]].strip())]
        longs = [r for r in runs if r[1] - r[0] >= 0.15 * SR]
        cut = {}
        # 1) концы предложений — по длинным паузам
        lo = 0
        for k in ends:
            exp = len(a) * sum(lens[: k + 1]) / sum(lens)
            cand = [r for r in longs if r[0] > lo]
            if cand:
                cut[k] = min(cand, key=lambda r: abs((r[0] + r[1]) / 2 - exp)); lo = cut[k][1]
        # 2) остальные границы — внутри отрезка между якорями, по доле символов
        for k in range(nb):
            if k in cut:
                continue
            pk = max([q for q in cut if q < k], default=None)
            nk = min([q for q in cut if q > k], default=None)
            s0 = cut[pk][1] if pk is not None else 0
            s1 = cut[nk][0] if nk is not None else len(a)
            first = pk + 1 if pk is not None else 0
            last = nk if nk is not None else nb
            prev = max([q for q in cut if q < k], default=None)
            lo = cut[prev][1] if prev is not None else 0
            exp = s0 + (s1 - s0) * sum(lens[first: k + 1]) / sum(lens[first: last + 1])
            cand = [r for r in runs if lo + SR // 5 < r[0] and r[1] < s1 - SR // 5]
            if cand:
                cut[k] = min(cand, key=lambda r: abs((r[0] + r[1]) / 2 - exp) / SR - 0.2 * min((r[1] - r[0]) / SR, 0.3))
            else:
                w = SR // 50
                a0, a1 = max(lo + SR // 5, int(exp - 0.8 * SR)), min(s1 - SR // 5, int(exp + 0.8 * SR))
                if a1 - a0 < 2 * w:
                    a0, a1 = lo + w, max(lo + 3 * w, s1 - w)
                seg = a[a0:a1]; n = max(1, len(seg) // w)
                e = (seg[: n * w].reshape(n, w) ** 2).mean(1)
                m = a0 + int(np.argmin(e)) * w
                cut[k] = (m, m + w)
                print(f'  {blk[k]}: граница по минимуму энергии')
        cuts = [cut[k] for k in range(nb)]
        pos = 0
        for k, j in enumerate(blk):
            if k < len(cuts):
                s, e = cuts[k]
                res[j] = (trim(a[pos:s + SR // 100]), (e - s) / SR)
                pos = max(s, e - SR // 100)
            else:
                res[j] = (trim(a[pos:]), 0.0)
    return [res[i] for i in range(len(texts))]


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
    engine = sys.argv[sys.argv.index('--engine') + 1] if '--engine' in sys.argv else CFG.get('engine', 'rhvoice')
    max_rub = float(sys.argv[sys.argv.index('--max-rub') + 1]) if '--max-rub' in sys.argv else 2.0
    texts = [x[0] for x in CFG['reels'][reel]]
    pre = sk_phrases(texts, max_rub, CFG.get('blocks', {}).get(reel)) if engine == 'speechkit' else None
    out_dir.mkdir(parents=True, exist_ok=True)
    tmp = out_dir / 'phr'
    tmp.mkdir(exist_ok=True)
    lead = CFG['lead']
    parts = [np.zeros(int(lead * SR), np.float32)]
    t = lead
    phrases, words = [], []
    for i, (text, pause) in enumerate(CFG['reels'][reel]):
        if engine == 'draft':
            # черновой хронометраж без голоса: темп Василия ≈18,5 симв./с, слоговая огибающая для рта
            n = int(max(0.42, len(sk_text(text)) / 18.5) * SR)
            tt = np.arange(n) / SR
            a = (0.35 * np.abs(np.sin(tt * np.pi * 5.2)) * np.sin(tt * 2 * np.pi * 160)).astype(np.float32)
        elif pre:
            a, natural = pre[i]
            pause = max(pause, min(natural, pause + 0.25))
        else:
            a = tts(text, tmp / f'{i:02d}.pcm')
        dur = len(a) / SR
        # внутренние паузы для разбиения на смысловые куски
        chunks = [c.strip() for c in re.split(r'(?<=[,—])\s+', text) if c.strip()]
        bounds = [0.0]
        # граница куска: самая длинная пауза рядом с ожидаемым местом, иначе само ожидаемое место
        tot = sum(sum(wweight(w) for w in c.split()) for c in chunks)
        acc, gs = 0, gaps(a)
        for c in chunks[:-1]:
            acc += sum(wweight(w) for w in c.split())
            exp = dur * acc / tot
            near = [x for x in gs if abs(x[0] - exp) < 0.22 and x[0] > bounds[-1] + 0.12]
            bounds.append(max(near, key=lambda x: x[1])[0] if near else max(exp, bounds[-1] + 0.12))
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
    print(reel, engine, round(len(v) / SR, 2), 's,', len(words), 'слов', f'потрачено за запуск {_spent:.2f} ₽' if pre else '')


if __name__ == '__main__':
    main()
