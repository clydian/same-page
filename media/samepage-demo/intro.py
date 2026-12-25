import subprocess as sp
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFont

s = "来看看合谱能帮你做些什么吧！"
im = Image.new("L", (2160, 288))
font = ImageFont.truetype(
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", 87, index=2
)
ImageDraw.Draw(im).text((1100, 135), s, font=font, anchor="mm", fill=255)
mask = np.array(im.resize((720, 96), Image.Resampling.LANCZOS)) / 255
p = sp.Popen(
    [
        "ffmpeg",
        "-v",
        "error",
        "-i",
        "picture.mp4",
        "-frames:v",
        "250",
        "-pix_fmt",
        "yuv420p",
        "-f",
        "rawvideo",
        "-",
    ],
    stdout=sp.PIPE,
)


def planes():
    b = bytearray(p.stdout.read(720 * 1280 * 3 // 2))
    return b, [
        np.frombuffer(b, "u1", count=h * w, offset=o).reshape(h, w)
        for h, w, o in [(1280, 720, 0), (640, 360, 921600), (640, 360, 1152000)]
    ]


for n in range(250):
    b, planes0 = planes()
    if 102 <= n <= 233:
        for k, z in enumerate(planes0):
            d = 1 if k == 0 else 2
            region = z[1120 // d : 1216 // d, 96 // d : 624 // d]
            bg = np.median(z[1120 // d : 1216 // d, 30 // d : 80 // d])
            alpha = np.clip(min((n - 159) / 6, (223 - n) / 6), 0, 1)
            m = mask.reshape(96 // d, d, 720 // d, d).mean((1, 3))[
                :, 96 // d : 624 // d
            ]
            region[:] = np.rint(bg + alpha * m * ([48, 126, 111][k] - bg))
    sys.stdout.buffer.write(b)
assert p.wait() == 0
