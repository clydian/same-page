import json
import subprocess as sp
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.io import wavfile as wav
from scipy.signal import resample_poly

r = 48000
m = json.loads(Path("rec/meta.json").read_text())
ts = np.array(m["times"]) - m["start"]
times = m["taps"]
assert len(times) == 13
audio = np.zeros((13 * 48000, 2), "f")


def put(t, y, g):
    i = round(t * r)
    audio[i : i + len(y)] += y[:, None] * g


put(0.248, wav.read("v27.wav")[1] / 32768.0, 1)
for k in m["hits"]:
    y = resample_poly(k["data"], 160, 147)
    if len(k["data"]) == 7938:
        ms = k["ms"] - m["start"]
        put(4 + ms / 1000, y, 1.28 if ms < 2400 else 2.15)
    else:
        tap = y
for ms in times:
    put(4 + ms / 1000, tap, 1.45)
audio.tofile("practice.raw")
encoder = sp.Popen(
    [
        "ffmpeg",
        "-v",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-s",
        "720x1280",
        "-pix_fmt",
        "rgb24",
        "-framerate",
        "24",
        "-i",
        "-",
        "-vf",
        "scale=out_color_matrix=bt709,format=yuv420p",
        "-c:v",
        "ffv1",
        "practice.mkv",
    ],
    stdin=sp.PIPE,
)


def send(im):
    encoder.stdin.write(im.tobytes())


def blend(a, b, u):
    u = min(1, max(0, u))
    return Image.blend(a, b, u * u * (3 - 2 * u))


@lru_cache(None)
def cap(t):
    im = Image.new("RGB", (1080, 168), "#F9F8F3")
    d = ImageDraw.Draw(im)
    lines = t.split("|")
    for j, line in enumerate(lines):
        f = ImageFont.truetype(
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 46, index=2
        )
        d.text(
            (540, 86 + (j - (len(lines) - 1) * 0.5) * 68),
            line,
            font=f,
            fill="#0B4C50",
            anchor="mm",
        )
    return im.resize((720, 112), Image.Resampling.LANCZOS)


@lru_cache(4)
def shot(i):
    return (
        Image.open(f"rec/{i}.jpg" if i >= 0 else "rec/result.png")
        .convert("RGB")
        .resize((680, 908), Image.Resampling.LANCZOS)
    )


def ui(i):
    im = frame.copy()
    im.paste(shot(i), (20, 176))
    return im


src = {n: Image.open(f"plate{n}.png").convert("RGB") for n in [*range(31), 72, 227]}
frame = src[72]
cues = [
    (-1, "遇到不太好掌握的节奏"),
    (2.25, "还可以把这几小节单独拿出来"),
    (4.58, "跟着节拍器练一练"),
    (6.4, "第 32 小节　·　三连音"),
    (8.95, "第 33 小节　·　附点与切分"),
    (11.86, "看看哪些音敲准了"),
]
for n in range(324):
    t = n / 24
    if n < 31:
        im = src[n].copy()
    elif n < 39:
        im = blend(src[30], ui(0), (n - 30) / 8)
    else:
        i = max(0, np.searchsorted(ts, (t - 4) * 1000 + 16) - 1)
        im = ui(i)
        if t >= 12.0:
            im = blend(im, ui(-1), (t - 12) * 9)
    j = max(j for j, (start, _) in enumerate(cues) if start <= t)
    cc = blend(
        cap(cues[j - 1][1] if j else "钢琴与人声　·　对照第一小节"),
        cap(cues[j][1]),
        (t - max(cues[j][0], 0) + 0.04) * 6,
    )
    im.paste(cc, (0, 1104))
    if n >= 317:
        im = blend(im, src[227], (n - 316) / 8)
    send(im)

encoder.stdin.close()
if encoder.wait():
    raise RuntimeError("Practice encoding failed")
