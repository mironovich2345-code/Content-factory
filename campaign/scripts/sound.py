"""Звук кампании: процедурные эффекты, музыка и сведение. Все звуки синтезируются кодом (собственные, без сторонних записей).

python3 campaign/scripts/sound.py <reel> <out_dir>
"""
import json, subprocess, sys, wave
from pathlib import Path
import numpy as np

SR = 48000
ROOT = Path(__file__).resolve().parents[1]
rng = np.random.default_rng(7)


def T(d):
    return np.arange(int(d * SR)) / SR


def env_ad(n, a=0.005, d=0.2):
    t = np.arange(n) / SR
    return np.minimum(1, t / max(a, 1e-4)) * np.exp(-np.maximum(0, t - a) / d)


def lp(x, fc):
    # однополюсный ФНЧ (дважды)
    a = np.exp(-2 * np.pi * fc / SR)
    for _ in range(2):
        y = np.empty_like(x)
        acc = 0.0
        for i in range(0, len(x), 4096):
            seg = x[i:i + 4096]
            out = np.empty_like(seg)
            for j, v in enumerate(seg):
                acc = (1 - a) * v + a * acc
                out[j] = acc
            y[i:i + 4096] = out
        x = y
    return x


def lpf(x, fc):
    """Быстрый ФНЧ через БПФ (мягкий спад)."""
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    X *= 1 / np.sqrt(1 + (f / fc) ** 4)
    return np.fft.irfft(X, len(x))


def hpf(x, fc):
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    X *= 1 / np.sqrt(1 + (fc / np.maximum(f, 1)) ** 4)
    return np.fft.irfft(X, len(x))


def bpf(x, lo, hi):
    return hpf(lpf(x, hi), lo)


def noise(d):
    return rng.standard_normal(int(d * SR))


def norm(x, peak=0.9):
    return x / (np.abs(x).max() + 1e-9) * peak


# ------------------------------------------------------------------ эффекты

def sfx_whoosh(d=0.4):
    t = T(d)
    n = noise(d)
    out = np.zeros_like(n)
    # скользящий полосовой фильтр по кускам
    seg = 1024
    for i in range(0, len(n), seg):
        k = i / len(n)
        fc = 400 + 3500 * np.sin(np.pi * k)
        out[i:i + seg] = bpf(n[max(0, i - 2048):i + seg], fc * 0.5, fc * 1.5)[-len(n[i:i + seg]):]
    return norm(out * np.sin(np.pi * t / d) ** 2, 0.8)


def sfx_pop():
    t = T(0.14)
    f = 900 * np.exp(-t * 25) + 250
    return norm(np.sin(2 * np.pi * np.cumsum(f) / SR) * env_ad(len(t), 0.002, 0.04), 0.8)


def sfx_click():
    n = hpf(noise(0.03), 2500) * env_ad(int(0.03 * SR), 0.0005, 0.006)
    return norm(n, 0.7)


def sfx_ding(f0=1320, d=1.0):
    t = T(d)
    x = sum(np.sin(2 * np.pi * f0 * h * t) / h ** 1.3 for h in (1, 2.01, 3.03, 4.2))
    return norm(x * env_ad(len(t), 0.002, 0.35), 0.6)


def sfx_clink():
    t = T(0.6)
    x = sum(np.sin(2 * np.pi * f * t) * np.exp(-t * dd) for f, dd in ((2100, 8), (3350, 10), (4720, 14), (6100, 18)))
    return norm(x * env_ad(len(t), 0.001, 0.3), 0.5)


def sfx_sip():
    d = 0.5
    t = T(d)
    n = bpf(noise(d), 600, 3000) * (0.5 + 0.5 * np.sin(2 * np.pi * 18 * t)) * np.sin(np.pi * t / d)
    return norm(n, 0.5)


def sfx_splash():
    d = 1.6
    t = T(d)
    n = lpf(noise(d), 3000) * env_ad(len(t), 0.01, 0.35)
    boom = np.sin(2 * np.pi * 70 * t) * env_ad(len(t), 0.005, 0.12)
    bub = np.zeros_like(t)
    for _ in range(30):
        s = int(rng.uniform(0.1, 1.4) * SR)
        dd = int(0.05 * SR)
        f = rng.uniform(500, 1600)
        tt = np.arange(dd) / SR
        chirp = np.sin(2 * np.pi * (f + 3000 * tt) * tt) * np.exp(-tt * 60)
        bub[s:s + dd] += chirp[: len(bub[s:s + dd])] * 0.25
    return norm(n + boom * 0.8 + bub, 0.9)


def amb_water(d):
    t = T(d)
    return norm(lpf(noise(d), 900) * (0.7 + 0.3 * np.sin(2 * np.pi * 0.3 * t)), 0.25)


def amb_birds(d):
    out = np.zeros(int(d * SR))
    for _ in range(int(d * 2.5)):
        s = int(rng.uniform(0, d - 0.3) * SR)
        dd = int(rng.uniform(0.06, 0.14) * SR)
        tt = np.arange(dd) / SR
        f = rng.uniform(2800, 4500)
        ch = np.sin(2 * np.pi * (f + 2500 * np.sin(2 * np.pi * 25 * tt) * 0.3) * tt) * np.sin(np.pi * tt / tt[-1])
        out[s:s + dd] += ch * rng.uniform(0.1, 0.25)
    return out


def sfx_purr(d=1.2):
    t = T(d)
    n = lpf(noise(d), 300) * (0.5 + 0.5 * np.sin(2 * np.pi * 26 * t)) * np.sin(np.pi * t / d)
    return norm(n, 0.6)


def sfx_cloche():
    t = T(1.4)
    x = sum(np.sin(2 * np.pi * f * t) * np.exp(-t * dd) for f, dd in ((820, 3), (1270, 4), (2110, 5), (2930, 7)))
    return norm(x * env_ad(len(t), 0.001, 0.6), 0.45)


def amb_murmur(d):
    out = lpf(noise(d), 500) * 0.4
    for _ in range(int(d * 6)):
        s = int(rng.uniform(0, d - 0.4) * SR)
        dd = int(rng.uniform(0.15, 0.4) * SR)
        tt = np.arange(dd) / SR
        f = rng.uniform(120, 260)
        v = np.sin(2 * np.pi * f * tt + 3 * np.sin(2 * np.pi * 5 * tt)) * np.sin(np.pi * tt / tt[-1])
        out[s:s + dd] += bpf(v, 200, 1500) * rng.uniform(0.05, 0.12)
    return norm(out, 0.3)


def sfx_boom():
    t = T(0.9)
    f = 90 * np.exp(-t * 4) + 38
    x = np.sin(2 * np.pi * np.cumsum(f) / SR) * env_ad(len(t), 0.002, 0.3)
    x += hpf(noise(0.9), 3000) * env_ad(len(t), 0.0005, 0.01) * 0.6
    return norm(x, 0.95)


def sfx_riser(d=1.0):
    t = T(d)
    n = noise(d)
    out = np.zeros_like(n)
    seg = 2048
    for i in range(0, len(n), seg):
        k = i / len(n)
        fc = 300 + 6000 * k ** 2
        out[i:i + seg] = bpf(n[max(0, i - 4096):i + seg], fc * 0.6, fc * 1.4)[-len(n[i:i + seg]):]
    return norm(out * (t / d) ** 2, 0.6)


def sfx_scratch():
    d = 0.55
    t = T(d)
    rate = 1 + 0.8 * np.sin(2 * np.pi * 3.5 * t) * np.exp(-t * 2)
    ph = np.cumsum(rate) / SR
    x = np.sin(2 * np.pi * 300 * ph) * 0.3 + bpf(noise(d), 800, 5000) * (0.5 + 0.5 * np.sin(2 * np.pi * 7 * t))
    return norm(x * np.sin(np.pi * t / d), 0.75)


def sfx_kiss():
    t = T(0.18)
    x = hpf(noise(0.18), 1500) * env_ad(len(t), 0.001, 0.015) + np.sin(2 * np.pi * (1200 - 3000 * t) * t) * env_ad(len(t), 0.005, 0.05) * 0.6
    return norm(x, 0.7)


def sfx_servo(d=0.6):
    t = T(d)
    f = 220 + 60 * np.sin(2 * np.pi * 2 * t)
    saw = 2 * ((np.cumsum(f) / SR) % 1) - 1
    return norm(bpf(saw, 300, 2500) * np.sin(np.pi * t / d), 0.35)


def sfx_clap():
    t = T(0.25)
    x = bpf(noise(0.25), 800, 6000) * env_ad(len(t), 0.0005, 0.04)
    x += np.sin(2 * np.pi * 180 * t) * env_ad(len(t), 0.001, 0.03) * 0.5
    return norm(x, 0.9)


def sfx_zipper():
    d = 0.45
    out = np.zeros(int(d * SR))
    k = 0.0
    while k < d - 0.01:
        s = int(k * SR)
        c = sfx_click() * 0.6
        out[s:s + len(c)] += c[: len(out[s:s + len(c)])]
        k += 0.012 + k * 0.01
    return norm(bpf(out, 1500, 9000), 0.6)


def sfx_tick():
    t = T(0.08)
    return norm(bpf(noise(0.08), 2000, 6000) * env_ad(len(t), 0.0005, 0.008) + np.sin(2 * np.pi * 3200 * t) * env_ad(len(t), 0.001, 0.02) * 0.4, 0.5)


def amb_applause(d):
    out = np.zeros(int(d * SR))
    for _ in range(int(d * 120)):
        s = int(rng.uniform(0, d - 0.05) * SR)
        c = bpf(noise(0.03), 900, 6000) * env_ad(int(0.03 * SR), 0.001, 0.008)
        out[s:s + len(c)] += c * rng.uniform(0.2, 0.6)
    t = T(d)
    return norm(out * np.minimum(1, t / 0.3) * np.minimum(1, (d - t) / 0.6), 0.5)


def sfx_typing(d=1.2):
    out = np.zeros(int(d * SR))
    k = 0.0
    while k < d - 0.05:
        s = int(k * SR)
        c = bpf(noise(0.03), 1500, 7000) * env_ad(int(0.03 * SR), 0.0005, 0.006)
        out[s:s + len(c)] += c * rng.uniform(0.3, 0.7)
        k += rng.uniform(0.06, 0.14)
    return norm(out, 0.4)


def sfx_scrub(d=2.0):
    t = T(d)
    return norm(bpf(noise(d), 800, 4000) * (0.3 + 0.7 * np.abs(np.sin(2 * np.pi * 1.9 * t))), 0.35)


def sfx_break():
    t = T(0.8)
    x = bpf(noise(0.8), 1500, 9000) * env_ad(len(t), 0.001, 0.12)
    for _ in range(12):
        s = int(rng.uniform(0, 0.4) * SR)
        f = rng.uniform(2500, 7000)
        tt = np.arange(int(0.2 * SR)) / SR
        x[s:s + len(tt)] += (np.sin(2 * np.pi * f * tt) * np.exp(-tt * 30))[: len(x[s:s + len(tt)])] * 0.3
    return norm(x, 0.7)


def sfx_clack(n=6):
    out = np.zeros(int(1.2 * SR))
    for i in range(n):
        s = int((0.05 + i * 0.17 + rng.uniform(0, 0.04)) * SR)
        tt = np.arange(int(0.06 * SR)) / SR
        c = np.sin(2 * np.pi * 1700 * tt) * np.exp(-tt * 120) + bpf(rng.standard_normal(len(tt)), 1000, 4000) * np.exp(-tt * 200) * 0.5
        out[s:s + len(c)] += c
    return norm(out, 0.5)


def sfx_beep():
    t = T(0.12)
    return norm(np.sign(np.sin(2 * np.pi * 2000 * t)) * env_ad(len(t), 0.002, 0.08), 0.25)


def sfx_glitch():
    d = 0.3
    x = np.round(noise(d) * 3) / 3 * (np.arange(int(d * SR)) // 1200 % 2)
    return norm(bpf(x, 300, 8000), 0.5)


def sfx_organ(d=3.0):
    t = T(d)
    out = np.zeros_like(t)
    chords = [(261.6, 329.6, 392.0), (349.2, 440.0, 523.3), (392.0, 493.9, 587.3), (261.6, 329.6, 392.0, 523.3)]
    seg = d / len(chords)
    for i, ch in enumerate(chords):
        m = (t >= i * seg) & (t < (i + 1) * seg + 0.1)
        tt = t[m] - i * seg
        for f in ch:
            for h, a in ((1, 1), (2, 0.5), (4, 0.25), (0.5, 0.4)):
                out[m] += a * np.sin(2 * np.pi * f * h * tt) * (1 + 0.05 * np.sin(2 * np.pi * 6 * tt))
    return norm(out * np.minimum(1, t / 0.1) * np.minimum(1, (d - t) / 0.3), 0.4)


def sfx_steps(d=1.2, rate=7):
    out = np.zeros(int(d * SR))
    for i in range(int(d * rate)):
        s = int(i / rate * SR)
        tt = np.arange(int(0.08 * SR)) / SR
        c = np.sin(2 * np.pi * 110 * tt) * np.exp(-tt * 50) + lpf(rng.standard_normal(len(tt)), 1200) * np.exp(-tt * 60) * 0.5
        out[s:s + len(c)] += c[: len(out[s:s + len(c)])]
    return norm(out, 0.6)


def sfx_door():
    x = sfx_boom()[: int(0.6 * SR)] * 0.8
    c = bpf(noise(0.6), 200, 3000) * env_ad(int(0.6 * SR), 0.001, 0.05)
    return norm(x + c, 0.9)


def sfx_hum(d):
    t = T(d)
    return norm(np.sin(2 * np.pi * 60 * t) + 0.5 * np.sin(2 * np.pi * 120 * t) + lpf(noise(d), 200) * 0.3, 0.12)


def sfx_fire(d=0.6):
    t = T(d)
    return norm(lpf(noise(d), 2500) * (t / d) * (0.6 + 0.4 * np.abs(noise(d))), 0.5)


def sfx_paper(n=3):
    out = np.zeros(int(1.0 * SR))
    for i in range(n):
        s = int(i * 0.25 * SR)
        c = bpf(noise(0.15), 2000, 9000) * np.sin(np.pi * np.arange(int(0.15 * SR)) / int(0.15 * SR))
        out[s:s + len(c)] += c
    return norm(out, 0.4)


def sfx_gramophone(d):
    t = T(d)
    crackle = (rng.random(len(t)) > 0.9993) * rng.standard_normal(len(t)) * 0.8
    return norm(crackle + lpf(noise(d), 1500) * 0.05, 0.3)


def sfx_shutter():
    x = np.zeros(int(0.22 * SR))
    for s, g in ((0, 1.0), (0.07, 0.8)):
        c = bpf(noise(0.04), 1500, 9000) * env_ad(int(0.04 * SR), 0.0005, 0.008) * g
        place(x, c, s)
    place(x, sfx_ding(5200, 0.15) * 0.12, 0.01)
    return norm(x, 0.7)


def sfx_horn():
    t = T(1.0)
    x = sum(np.sin(2 * np.pi * f * h * t) / h for f in (196, 247, 294, 392) for h in (1, 2, 3, 4, 5))
    return norm(lpf(x, 1800) * np.minimum(1, t / 0.05) * np.exp(-t * 2.2), 0.6)


def sfx_crickets(d=1.6):
    t = T(d)
    return norm(np.sin(2 * np.pi * 4300 * t) * (np.sin(2 * np.pi * 26 * t) > 0) * (np.sin(2 * np.pi * 1.7 * t) > -0.1), 0.3)


def sfx_switch():
    x = np.zeros(int(0.12 * SR)); place(x, sfx_click(), 0); place(x, sfx_click() * 0.7, 0.045)
    return norm(x, 0.8)


def sfx_laugh(d=2.4):
    # мультяшный смех «ха-ха»: короткие гласные с падающим тоном, два голоса
    x = np.zeros(int(d * SR))
    for f0, st, dt in ((330, 0.0, 0.17), (210, 0.08, 0.2)):
        k = st
        while k < d - 0.2:
            tt = np.arange(int(0.13 * SR)) / SR
            f = f0 * (1.15 - 0.9 * tt)
            ph_ = 2 * np.pi * np.cumsum(f) / SR
            v = bpf(sum(np.sin(h * ph_) / h for h in range(1, 12)), 600, 1700) * np.sin(np.pi * tt / tt[-1]) ** 0.6
            place(x, v + bpf(rng.standard_normal(len(tt)), 1500, 4000) * 0.05, k)
            k += dt * rng.uniform(0.9, 1.15)
    return norm(x, 0.5)


SFX = {
    'shutter': sfx_shutter, 'horn': sfx_horn, 'crickets': sfx_crickets, 'switch': sfx_switch, 'laugh': sfx_laugh,
    'whoosh': lambda: sfx_whoosh(0.35), 'whooshL': lambda: sfx_whoosh(0.6), 'pop': sfx_pop, 'click': sfx_click, 'ding': sfx_ding,
    'ding2': lambda: sfx_ding(1760, 0.8), 'clink': sfx_clink, 'sip': sfx_sip, 'splash': sfx_splash, 'purr': sfx_purr, 'cloche': sfx_cloche,
    'boom': sfx_boom, 'riser': sfx_riser, 'scratch': sfx_scratch, 'kiss': sfx_kiss, 'servo': sfx_servo, 'clap': sfx_clap, 'zipper': sfx_zipper,
    'tick': sfx_tick, 'typing': sfx_typing, 'scrub': sfx_scrub, 'break': sfx_break, 'clack': sfx_clack, 'beep': sfx_beep, 'glitch': sfx_glitch,
    'organ': lambda: sfx_organ(4.6), 'steps': sfx_steps, 'door': sfx_door, 'fire': sfx_fire, 'paper': sfx_paper,
}

# ------------------------------------------------------------------ музыка

def midi(n):
    return 440 * 2 ** ((n - 69) / 12)


def reverb(x, d=1.6, mix=0.25):
    n = int(d * SR)
    ir = rng.standard_normal(n) * np.exp(-np.arange(n) / SR * 4)
    ir = lpf(ir, 5000)
    y = np.fft.irfft(np.fft.rfft(x, len(x) + n) * np.fft.rfft(ir, len(x) + n))[: len(x)]
    return x * (1 - mix) + norm(y, np.abs(x).max()) * mix


def kick(a=1.0):
    t = T(0.35)
    f = 120 * np.exp(-t * 30) + 45
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 9) * a


def snare(a=0.6):
    t = T(0.25)
    return (bpf(noise(0.25), 1200, 7000) * np.exp(-t * 18) + np.sin(2 * np.pi * 190 * t) * np.exp(-t * 25) * 0.5) * a


def hat(a=0.25, d=0.05):
    t = T(d)
    return hpf(noise(d), 7000) * np.exp(-t * 70) * a


def ep(notes, d, a=0.18):
    """Электропиано: синус + колокольчик-обертон."""
    t = T(d)
    x = np.zeros_like(t)
    for n in notes:
        f = midi(n)
        x += np.sin(2 * np.pi * f * t + 0.6 * np.sin(2 * np.pi * f * 2 * t) * np.exp(-t * 3))
    return x * env_ad(len(t), 0.004, 0.9) * a


def pluck(n, d=0.3, a=0.2):
    t = T(d)
    f = midi(n)
    x = sum(np.sin(2 * np.pi * f * h * t) / h for h in (1, 2, 3, 4)) * np.exp(-t * 12)
    return x * a


def bass(n, d, a=0.35):
    t = T(d)
    f = midi(n)
    x = np.sin(2 * np.pi * f * t) + 0.3 * np.sin(2 * np.pi * 2 * f * t)
    return x * env_ad(len(t), 0.005, d * 0.8) * a


def saw_chord(notes, d, a=0.08, fc=2500):
    t = T(d)
    x = np.zeros_like(t)
    for n in notes:
        for det in (-0.08, 0.08):
            f = midi(n + det)
            x += 2 * ((f * t) % 1) - 1
    x = lpf(x, fc)
    return x * np.minimum(1, t / 0.02) * np.minimum(1, (d - t) / 0.05) * a


def pad(notes, d, a=0.06):
    t = T(d)
    x = sum(np.sin(2 * np.pi * midi(n) * t) + 0.4 * np.sin(2 * np.pi * midi(n) * 2.003 * t) for n in notes)
    return x * np.minimum(1, t / 0.6) * np.minimum(1, (d - t) / 0.6) * a


def place(buf, x, t):
    s = int(t * SR)
    if s >= len(buf) or s + len(x) <= 0:
        return
    if s < 0:
        x = x[-s:]
        s = 0
    e = min(len(buf), s + len(x))
    buf[s:e] += x[: e - s]


def music(style, dur, sections):
    buf = np.zeros(int((dur + 2) * SR))
    if style == 'lounge':
        bpm = 90
        prog = [[65, 69, 72, 76], [64, 67, 71, 74], [62, 65, 69, 72], [60, 64, 67, 71]]
        roots = [41, 40, 38, 36]
    elif style == 'keynote':
        bpm = 104
        prog = [[57, 60, 64], [53, 57, 60], [55, 59, 62], [52, 55, 59]]
        roots = [45, 41, 43, 40]
    elif style == 'epic':
        bpm = 96
        prog = [[50, 57, 62, 65], [46, 53, 58, 62], [53, 57, 60, 65], [48, 55, 60, 64]]
        roots = [38, 34, 41, 36]
    elif style == 'noir':
        bpm = 92
        prog = [[57, 60, 64, 67], [55, 58, 62, 65], [53, 57, 60, 64], [52, 56, 59, 62]]
        roots = [45, 43, 41, 40]
    elif style == 'funeral':
        bpm = 88
        prog = [[57, 60, 64], [53, 57, 60], [50, 53, 57], [52, 56, 59]]
        roots = [45, 41, 38, 40]
    else:
        bpm = 118
        prog = [[61, 65, 68], [58, 61, 65], [54, 58, 61], [56, 60, 63]]
        roots = [49, 46, 42, 44]
    beat = 60 / bpm
    bar = beat * 4
    t = 0.0
    bi = 0
    while t < dur + 1:
        ch = prog[bi % 4]
        r = roots[bi % 4]
        sec = next((s for s in sections if s[0] <= t < s[1]), None)
        mode = sec[2] if sec else 'full'
        if mode == 'mute':
            pass
        elif mode == 'bright':
            # светлая тема после поворота: общий пульс, мажорные аккорды
            up = [[60, 64, 67], [65, 69, 72], [57, 60, 64], [55, 59, 62]][bi % 4]
            rr = [36, 41, 33, 43][bi % 4]
            for k in range(8):
                place(buf, pluck(up[k % 3] + 12 * (k % 2), 0.25, 0.14), t + k * beat / 2)
            for k in range(4):
                place(buf, kick(0.7) if k % 2 == 0 else snare(0.32), t + k * beat)
                place(buf, hat(0.12), t + k * beat + beat / 2)
                place(buf, bass(rr + (7 if k == 3 else 0), beat * 0.8), t + k * beat)
            place(buf, ep(up, bar, 0.08), t)
        elif mode == 'hype':
            # пародийный «мотивационный» бит
            for k in range(4):
                place(buf, kick(1.0), t + k * beat)
                place(buf, snare(0.5) if k % 2 else np.zeros(1), t + k * beat)
                for h in range(4):
                    place(buf, hat(0.16, 0.04), t + k * beat + h * beat / 4)
            for k in range(8):
                place(buf, saw_chord([57 + bi % 2 * 3, 64 + bi % 2 * 3, 69], beat * 0.4, 0.07, 3500), t + k * beat / 2)
                place(buf, bass(33 + bi % 2 * 3, beat * 0.4, 0.4), t + k * beat / 2)
        elif style == 'epic':
            place(buf, saw_chord(ch, bar, 0.05, 1500), t)
            for k in range(16):
                place(buf, pluck(ch[(k * 2) % 4] + (12 if k % 4 == 0 else 0), 0.16, 0.13), t + k * beat / 4)
            for k in (0, 1.5, 2, 3, 3.5):
                place(buf, kick(1.0 if k in (0, 2) else 0.55), t + k * beat)
            place(buf, snare(0.4), t + beat); place(buf, snare(0.4), t + 3 * beat)
            place(buf, bass(r, bar * 0.9, 0.4), t)
        elif style == 'noir':
            for k, st in enumerate((0, 3, 7, 10)):
                place(buf, bass(r + st, beat * 0.8, 0.42), t + k * beat)
                place(buf, hat(0.13, 0.09), t + k * beat)
                place(buf, hat(0.08, 0.05), t + k * beat + beat * 0.66)
            place(buf, ep(ch, beat * 0.6, 0.12), t + beat * 1.66)
            place(buf, ep(ch, beat * 0.5, 0.1), t + beat * 3.66)
            if bi % 2:
                place(buf, pluck(ch[3] + 12, 0.5, 0.12), t + beat * 2.5)
        elif style == 'funeral':
            place(buf, pad([n - 12 for n in ch], bar, 0.09), t)
            place(buf, kick(0.8), t); place(buf, kick(0.5), t + beat * 1.5); place(buf, kick(0.7), t + beat * 2)
            place(buf, ep([ch[0] + 12], beat * 1.4, 0.14), t)
            place(buf, ep([ch[2]], beat * 0.5, 0.12), t + beat * 1.5)
            place(buf, ep([ch[1] + 12], beat * 1.8, 0.14), t + beat * 2)
            for k in range(4):
                place(buf, snare(0.1), t + beat * (3.5 + k * 0.125))
        elif style == 'lounge':
            place(buf, ep(ch, bar), t)
            place(buf, ep(ch, beat * 1.5, 0.1), t + beat * 2.5)
            for k in range(4):
                place(buf, kick(0.8) if k in (0,) else np.zeros(1), t + k * beat)
                if k == 2:
                    place(buf, kick(0.5), t + k * beat + beat * 0.5)
                if k in (1, 3):
                    place(buf, snare(0.35), t + k * beat)
                for h in range(2):
                    place(buf, hat(0.12 if h else 0.18), t + k * beat + h * beat / 2 + (0.03 if h else 0))
            place(buf, bass(r, beat * 1.5), t)
            place(buf, bass(r + 7, beat * 0.9), t + beat * 2)
            place(buf, bass(r, beat * 0.9), t + beat * 3)
        elif style == 'keynote':
            if mode == 'old':
                # «граммофон»: регтайм-аккомпанемент
                for k in range(4):
                    place(buf, pluck(r - 12 if k % 2 == 0 else r - 5, 0.25, 0.25), t + k * beat)
                    place(buf, pluck(ch[k % 3] + 12, 0.18, 0.14), t + k * beat + beat / 2)
            else:
                for k in range(8):
                    place(buf, pluck(ch[k % 3] + 12 * (k % 2), 0.22, 0.13), t + k * beat / 2)
                for k in range(4):
                    if k in (0, 2):
                        place(buf, kick(0.7), t + k * beat)
                    if k in (1, 3):
                        place(buf, snare(0.3), t + k * beat)
                    place(buf, hat(0.1), t + k * beat + beat / 2)
                place(buf, pad(ch, bar, 0.04), t)
                place(buf, bass(r, beat * 1.8), t)
                place(buf, bass(r, beat * 1.8), t + beat * 2)
        else:
            if mode == 'sad':
                place(buf, pad([n - 12 for n in [57, 60, 64]], bar, 0.07), t)
            elif mode == 'organ':
                pass
            else:
                for k in range(4):
                    place(buf, kick(0.9), t + k * beat)
                    if k in (1, 3):
                        place(buf, snare(0.45), t + k * beat)
                    for h in range(4):
                        place(buf, hat(0.09 if h % 2 else 0.14, 0.04), t + k * beat + h * beat / 4)
                for k in range(8):
                    if k % 3 != 2:
                        place(buf, saw_chord(ch, beat * 0.45, 0.06, 2800), t + k * beat / 2)
                for k in range(8):
                    place(buf, bass(r if k % 4 != 3 else r + 7, beat * 0.45, 0.3), t + k * beat / 2)
        t += bar
        bi += 1
    buf = reverb(buf, 1.4, 0.18)
    return buf


# ------------------------------------------------------------------ сведение

def read_wav(p):
    with wave.open(str(p)) as w:
        a = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float64) / 32768
        sr = w.getframerate()
    assert sr == SR
    return a


def write_wav(p, x):
    with wave.open(str(p), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes())


def anchor(tl, a):
    if isinstance(a, (int, float)):
        return float(a)
    if a.startswith('p'):
        end = a.endswith('e')
        i = int(a[1:-1] if end else a[1:])
        return tl['phrases'][i]['end' if end else 'start']
    if a.startswith('w:'):
        _, p, sub = a.split(':')
        for w in tl['words']:
            if w['p'] == int(p) and sub.lower() in w['w'].lower():
                return w['start']
        return tl['phrases'][int(p)]['start']
    raise ValueError(a)


def main():
    reel, out = sys.argv[1], Path(sys.argv[2])
    cfg = json.loads((ROOT / 'data' / 'sound.json').read_text())[reel]
    tl = json.loads((out / 'timeline.json').read_text())
    dur = tl['duration']
    n = int(dur * SR)
    voice = read_wav(out / 'voice.wav')
    # --beep: слово из cfg['censor'] закрывается сигналом, файл mix_beep.wav
    beep = '--beep' in sys.argv
    if beep:
        c = cfg['censor']
        p0 = tl['phrases'][c['p']]['start']
        i0, i1 = int((p0 + c['from']) * SR), int((p0 + c['to']) * SR)
        fade = np.minimum(1, np.minimum(np.arange(i1 - i0), np.arange(i1 - i0)[::-1]) / (0.008 * SR))
        voice[i0:i1] = voice[i0:i1] * (1 - fade) + 0.22 * fade * np.sin(2 * np.pi * 1000 * np.arange(i1 - i0) / SR)
    # обработка голоса: срез низа, лёгкий «эфирный» подъём присутствия
    v = hpf(voice, 90)
    pres = bpf(v, 2500, 6000)
    v = v + pres * 0.35
    v = np.pad(v, (0, max(0, n - len(v))))[:n]
    # музыка: базовая дорожка + альтернативные версии по участкам (с мягкими переходами)
    secs = [(anchor(tl, sct[0]) + (sct[3] if len(sct) > 3 else 0), anchor(tl, sct[1]) + (sct[4] if len(sct) > 4 else 0), sct[2]) for sct in cfg.get('sections', [])]
    m = music(cfg['music'], dur, [])[:n]
    m = np.pad(m, (0, max(0, n - len(m))))
    alts = {}
    for a, b, mode in secs:
        if mode not in alts:
            alt = np.zeros(n) if mode == 'mute' else np.pad(music(cfg['music'], dur, [(0, 999, mode)])[:n], (0, 0))
            alt = np.pad(alt, (0, max(0, n - len(alt))))[:n]
            if mode == 'old':
                alt = bpf(alt, 300, 3000) * 1.6 + sfx_gramophone(n / SR)[:n]
            alts[mode] = alt
        tt = np.arange(n) / SR
        w = np.clip(np.minimum((tt - a) / 0.08 + 1, (b - tt) / 0.08 + 1), 0, 1)
        m = m * (1 - w) + alts[mode] * w
    # подхват голосом (сайдчейн): музыка тише на речи
    win = int(0.05 * SR)
    venv = np.sqrt(np.convolve(v ** 2, np.ones(win) / win, mode='same'))
    duck = 1 - 0.55 * np.clip(venv / (venv.max() * 0.25), 0, 1)
    sm = int(0.12 * SR)
    duck = np.convolve(duck, np.ones(sm) / sm, mode='same')
    tail = np.minimum(1, (dur - np.arange(n) / SR) / 0.8)
    m = m / (np.abs(m).max() + 1e-9) * cfg.get('musicGain', 0.30) * duck * np.clip(tail, 0, 1)
    # эффекты
    fx = np.zeros(n + SR * 4)
    for c in cfg['sfx']:
        a, off, name, gain = c[0], c[1], c[2], c[3]
        if name.startswith('amb:'):
            kind, d = name[4:].split('/')
            x = {'water': amb_water, 'birds': amb_birds, 'murmur': amb_murmur, 'applause': amb_applause, 'hum': sfx_hum, 'gram': sfx_gramophone, 'typing': sfx_typing, 'scrub': sfx_scrub}[kind](float(d))
        else:
            x = SFX[name]()
        place(fx, x * 10 ** (gain / 20), anchor(tl, a) + off)
    fx = fx[:n]
    if '--no-voice' in sys.argv:  # черновик без озвучки
        v = v * 0
    mix = v * 1.0 + m + fx * cfg.get('fxGain', 0.55)
    raw = out / ('mix_beep_raw.wav' if beep else 'mix_raw.wav')
    write_wav(raw, mix / (np.abs(mix).max() + 1e-9) * 0.7)
    subprocess.run(['ffmpeg', '-y', '-v', 'error', '-i', str(raw), '-af', 'acompressor=threshold=-18dB:ratio=3:attack=5:release=120,loudnorm=I=-14:TP=-1.5:LRA=9', '-ar', '48000', '-ac', '2', str(out / ('mix_beep.wav' if beep else 'mix.wav'))], check=True)
    print(reel, 'звук готов')


if __name__ == '__main__':
    main()
