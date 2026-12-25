import json
import sys
from bisect import bisect_right
from functools import lru_cache
from pathlib import Path

from edit import N, at
from PIL import Image, ImageDraw, ImageFont

cues = dict(
    sorted(
        (at(float(k)), v)
        for k, v in json.loads(Path("subtitles.json").read_text()).items()
    )
)


@lru_cache(None)
def sub(t):
    im = Image.new("RGB", (1080, 168), "#F9F8F3")
    d = ImageDraw.Draw(im)
    lines = cues[t].split("|")
    for j, line in enumerate(lines):
        for s in range(46, 33, -1):
            f = ImageFont.truetype(
                "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", s
            )
            if d.textlength(line, font=f) < 981:
                break
        d.text(
            (540, 86 + (j - (len(lines) - 1) * 0.5) * 68),
            line,
            font=f,
            fill="#0B4C50",
            anchor="mm",
        )
    return im.resize((720, 112), 1)


ts = sorted(cues)
for i in range(N):
    t = i / 24
    j = max(0, bisect_right(ts, t) - 1)
    im = sub(ts[j])
    if j > 0 and t - ts[j] < 0.16:
        im = Image.blend(sub(ts[j - 1]), im, (t - ts[j]) / 0.16)
    sys.stdout.buffer.write(im.tobytes())
