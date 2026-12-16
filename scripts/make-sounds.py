"""Writes src/sounds/{move,capture,notify}.mp3 from scratch.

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


def notify():
    t = np.arange(int(SR * 0.6)) / SR
    y = np.zeros(len(t))
    for start, gain in [(0, 1.0), (0.3, 0.3)]:
        tt = np.clip(t - start, 0, None)
        env = np.where(t >= start, np.minimum(1, tt / 0.005) * np.exp(-tt / 0.09), 0)
        y += gain * env * (np.sin(2 * np.pi * 565 * tt) + 0.3 * np.sin(2 * np.pi * 1130 * tt) + 0.12 * np.sin(2 * np.pi * 1695 * tt))
    return y / np.abs(y).max() * 0.8


def write(name, y):
    subprocess.run(
        ['ffmpeg', '-v', 'quiet', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '1', '-i', '-', '-b:a', '64k', f'src/sounds/{name}.mp3'],
        input=y.astype(np.float32).tobytes(),
        check=True,
    )


if __name__ == '__main__':
    write('move', move())
    write('capture', capture())
    write('notify', notify())
