import subprocess as sp
import wave

import numpy as np

# Frame-exact, half-open source intervals. Transition heads crossfade from preceding held image.
ranges = [
    (0, 89.72),
    (96.46, 144.38),
    (153.42, 189.79),
    (144.63, 153.17),
    (190.25, 4678 / 24),
]
cuts = [(round(a * 24), round(b * 24)) for a, b in ranges]
insert = 193


def at(t):
    n = 0
    for idx, (a, b) in enumerate(cuts):
        if idx == 3:
            n += insert
        if a - 0.5 <= t * 24 < b:
            return (n - a) / 24 + t
        n += b - a
    raise ValueError(t)


N = insert + sum(b - a for a, b in cuts)
positions = [
    0.36,
    4.47,
    9.52,
    14.55,
    21.27,
    26.42,
    29.66,
    33.9,
    43.94,
    47.84,
    53.52,
    58.42,
    69.61,
    81.46,
    84.73,
    96.75,
    104.99,
    112.03,
    116.72,
    122.39,
    128.32,
    133.14,
    138.82,
    153.94,
    170.51,
    174.46,
    177.84,
    185.04,
    144.76,
    149.67,
    190.73,
]


def mix():
    raw = np.fromfile("bed.raw", "<f4").reshape(-1, 2)
    base = []
    for i, (a, b) in enumerate(cuts):
        part = raw[a * 2000 : b * 2000].copy()
        if i:
            part[:4500] *= np.linspace(0, 1, 4500)[:, None]
        if i < len(cuts) - 1:
            part[-4500:] *= np.linspace(1, 0, 4500)[:, None]
        base.append(part)
    base.insert(3, np.zeros((insert * 2000, 2), "f"))
    track = np.concatenate(base)
    track[169 * 48000 : 182 * 48000] = np.fromfile("practice.raw", "<f4").reshape(
        13 * 48000, 2
    )
    times = [at(t) for t in positions]
    for i, t in enumerate(times):
        if i in (1, 27, 30):
            continue
        pitch = [1.19, 1.095, 1.17, 1.045][sum(i >= j for j in [8, 15, 22])]
        if i == 15:
            pitch = 1.075
        rate = {
            7: 1.045,
            8: 1.035,
            9: 1.065,
            10: 1.02,
            12: 1.025,
            13: 1.05,
            14: 1.07,
            28: 1.04,
            29: 1.07,
        }.get(i, 1)
        filters = f"asetrate={round(24000 * pitch)},aresample=48000,atempo={rate / pitch:.7f},highpass=f=74"
        y = np.frombuffer(
            sp.check_output(
                [
                    "ffmpeg",
                    "-v",
                    "error",
                    "-i",
                    f"v{i:02}.wav",
                    "-af",
                    filters,
                    "-ar",
                    "48000",
                    "-f",
                    "f32le",
                    "-",
                ]
            ),
            "<f4",
        ).copy()
        y[:240] *= np.linspace(0, 1, 240)
        y[-600:] *= np.linspace(1, 0, 600)
        y *= 0.113 / y.std()
        ix = abs(y) > 0.57
        y[ix] = np.sign(y[ix]) * (0.57 + 0.20 * np.tanh((abs(y[ix]) - 0.57) / 0.20))
        j = round(t * 48000)
        track[j : j + len(y)] += y[:, None]
    # Mastered stereo excerpts include the underlying sound bed.
    for name, a, b in [
        ("sing", 147.97, 153.46),
        ("compare", 163.945, 166.9),
        ("intro", 4.47, 8.855),
    ]:
        track[round(a * 48000) : round(b * 48000)] = np.fromfile(
            name + ".f32", "<f4"
        ).reshape(-1, 2)
    with wave.open("v30.wav") as w:
        cta = np.frombuffer(w.readframes(w.getnframes()), "<i2") / 32768
    j = round(
        191.0633 * 48000
    )  # Approved CTA starts two samples before frame-based rounding.
    track[j : j + len(cta)] += cta[:, None]
    assert np.max(abs(track)) < 1
    track.astype("<f4").tofile("mix.raw")


if __name__ == "__main__":
    mix()
