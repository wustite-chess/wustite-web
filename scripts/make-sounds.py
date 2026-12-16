"""Writes src/sounds/{move,capture,check,castle,mate}.mp3 from scratch.

Each hit is band-limited noise plus a low thump and a few damped sine modes,
tuned by ear and by spectrum to feel like a wooden piece on a board.
Needs numpy and ffmpeg: python scripts/make-sounds.py
"""
import subprocess
import numpy as np

SR = 44100
PARAMS = {"Move": {"ng": 0.9948764086645179, "lo": 354.3172299606942, "hi": 358.9994744738831, "ntau": 0.002709138743205389, "tg": 0.20683101324554382, "tf": 25.21326703014301, "ttau": 0.0127799363425001, "mg": 0.04236752921758599, "mtau": 0.012787716337352968, "modes": [449.5938062189744, 922.5282968504624, 1421.1123805485868, 702.4726474813989], "off": 0.004494501529213758, "g2": 0.10090613806613703}, "Capture": {"ng": 0.3427693854861823, "lo": 335.5066864881505, "hi": 3738.4087786406044, "ntau": 0.005076672410996698, "tg": 0.12811643315508062, "tf": 82.64326941494802, "ttau": 0.012670891135641753, "mg": 0.12332256483983799, "mtau": 0.009403491915908054, "modes": [569.1497345329335, 809.4027563309984, 1412.7464353667965, 1804.1495924131925], "off": 0.03577503874836242, "g2": 0.19230636196683648}}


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
        y = place(y, bell([(f, 1), (f * 2, 0.3), (f * 3, 0.1)], 0.9 if i == 2 else 0.5, 0.35 if i == 2 else 0.12, 0.55), at)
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
