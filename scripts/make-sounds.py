"""Writes src/sounds/{move,capture,check,castle,mate}.mp3 from scratch.

Each hit is band-limited noise plus a low thump and a few damped sine modes,
tuned by ear and by spectrum to feel like a wooden piece on a board.
Needs numpy and ffmpeg: python scripts/make-sounds.py
"""
import subprocess
import numpy as np

SR = 44100
PARAMS = {"Move": {"ng": 0.7887297831044104, "lo": 154.81263588830348, "hi": 922.0600867839375, "ntau": 0.015183642476822527, "tg": 0.39322238390607106, "tf": 84.69020386143195, "ttau": 0.014735478349078021, "mg": 0.18087728487833474, "mtau": 0.008824020512549716, "modes": [2695.319472753031, 2082.7524125204523, 1168.8507916961478, 1555.520642244996], "off": 0.004494501529213758, "g2": 0.10090613806613703}, "Capture": {"ng": 0.9765120257029216, "lo": 260.7272200872119, "hi": 3278.4020360580007, "ntau": 0.008386242769141445, "tg": 0.3761594784488191, "tf": 119.15632324248577, "ttau": 0.015194414880250438, "mg": 0.2503158319675567, "mtau": 0.010267000374881336, "modes": [872.0462650609621, 756.7391604922728, 575.4544738209539, 1541.6609364444564], "off": 0.031569914746255825, "g2": 0.5381338827006992}}


def bandnoise(n, lo, hi, seed):
    spec = np.fft.rfft(np.random.default_rng(seed).standard_normal(n))
    freqs = np.fft.rfftfreq(n, 1 / SR)
    spec[(freqs < lo) | (freqs > hi)] = 0
    y = np.fft.irfft(spec, n)
    return y / np.abs(y).max()


def hit(p, dur):
    t = np.arange(int(SR * dur)) / SR
    y = p['ng'] * bandnoise(len(t), p['lo'], p['hi'], 3) * np.exp(-t / p['ntau'])
    y += p['tg'] * np.sin(2 * np.pi * p['tf'] * t) * np.exp(-t / p['ttau'])
    for i, f in enumerate(p['modes']):
        y += p['mg'] * np.sin(2 * np.pi * f * t + i) * np.exp(-t / p['mtau'])
    return y * np.minimum(1, t / 0.0008)


def move():
    y = hit(PARAMS['Move'], 0.14)
    return y / np.abs(y).max() * 0.95


def capture():
    p = PARAMS['Capture']
    y = hit(p, 0.3)
    second = hit(dict(p, tg=p['tg'] * 0.5), 0.3)
    off = int(p['off'] * SR)
    y[off:] += p['g2'] * second[: len(y) - off]
    return y / np.abs(y).max() * 0.95


def place(y, part, at):
    """Adds `part` into `y` starting `at` seconds in, growing `y` if needed."""
    start = int(at * SR)
    if start + len(part) > len(y):
        y = np.concatenate([y, np.zeros(start + len(part) - len(y))])
    y[start : start + len(part)] += part
    return y


def bell(freqs, dur, tau, gain=1.0):
    """A soft struck tone: each partial in `freqs` as (Hz, level)."""
    t = np.arange(int(SR * dur)) / SR
    env = np.minimum(1, t / 0.004) * np.exp(-t / tau)
    return gain * env * sum(level * np.sin(2 * np.pi * f * t) for f, level in freqs)


def check():
    # A move hit played harder and brighter, with a short high click on top
    p = PARAMS['Move']
    y = hit(dict(p, lo=p['lo'] * 1.6, hi=p['hi'] * 1.8, ng=p['ng'] * 1.3), 0.16)
    t = np.arange(int(SR * 0.012)) / SR
    click = bandnoise(len(t), 2500, 7000, 9) * np.exp(-t / 0.002)
    y = place(y / np.abs(y).max(), 0.5 * click, 0)
    y = place(y, bell([(1320, 1), (2640, 0.25)], 0.12, 0.03, 0.18), 0.004)
    return y / np.abs(y).max() * 0.95


def castle():
    # King then rook: two move hits, the second a little higher and softer
    p = PARAMS['Move']
    first = hit(p, 0.14)
    second = hit(dict(p, modes=[m * 1.12 for m in p['modes']], tf=p['tf'] * 1.1), 0.14)
    y = place(first / np.abs(first).max(), 0.8 * second / np.abs(second).max(), 0.085)
    return y / np.abs(y).max() * 0.95


def mate():
    # The capture knock, then a falling three-note chime that rings out
    knock = capture()
    y = place(np.zeros(1), knock, 0)
    for i, (f, at) in enumerate([(784, 0.10), (659, 0.24), (523, 0.38)]):
        y = place(y, bell([(f, 1), (f * 2, 0.3), (f * 3, 0.1)], 2.2 if i == 2 else 0.9, 0.35 if i == 2 else 0.12, 0.55), at)
    y[-SR // 2 :] *= np.linspace(1, 0, SR // 2) ** 2
    return y / np.abs(y).max() * 0.9


def write(name, y):
    subprocess.run(
        ['ffmpeg', '-v', 'quiet', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '1', '-i', '-', '-b:a', '64k', f'src/sounds/{name}.mp3'],
        input=y.astype(np.float32).tobytes(),
        check=True,
    )


if __name__ == '__main__':
    write('move', move())
    write('capture', capture())
    write('check', check())
    write('castle', castle())
    write('mate', mate())
