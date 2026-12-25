import sys

import numpy as np
from edit import cuts
from PIL import Image

src = np.memmap("source.yuv", dtype="uint8", mode="r", shape=(4678, 1382400))


def ease(u):
    u = np.clip(u, 0, 1)
    return u * u * (3 - 2 * u)


def blend(x, y, a):
    return (x.astype("f") * (1 - a) + y.astype("f") * a + 0.5).astype("uint8")


def zoom(frame, z, cx, cy):
    if z <= 1:
        return frame
    out = []
    for j, (p, q) in enumerate([(0, 921600), (921600, 1152000), (1152000, 1382400)]):
        m = 1 if j == 0 else 2
        im = frame[p:q].reshape(1280 // m, 720 // m).copy()
        region = im[180 // m : 1080 // m, 24 // m : 696 // m]
        h, w = region.shape
        x = cx * w * (1 - 1 / z)
        y = cy * h * (1 - 1 / z)
        region[:] = Image.fromarray(region).resize(
            (w, h), Image.Resampling.BICUBIC, box=(x, y, x + w / z, y + h / z)
        )
        out.append(im.ravel())
    return np.concatenate(out)


def image(n):
    t = n / 24
    if 82.20 <= t < 85.56:
        still = zoom(
            src[round(82.2 * 24)], 1 + 0.08 * ease((t - 82.2) / 2.35), 0.83, 0.54
        )
        if t > 85.22:
            return blend(still, src[round(86.1 * 24)], ease((t - 85.22) / 0.34))
        return still
    if 85.56 <= t < 89.81:
        return zoom(
            src[round(86.1 * 24)], 1 + 0.038 * ease((t - 85.56) / 4.1), 0.5, 0.46
        )
    if 116.125 <= t < 122.51:
        still = src[round(100.40 * 24)].copy()
        for ch in range(3):
            w, _h, m, offset = [
                (720, 1280, 1, 0),
                (360, 640, 2, 921600),
                (360, 640, 2, 1152000),
            ][ch]
            a = offset + w * (174 // m)
            still[offset:a] = src[round(117.3 * 24), offset:a]
        if t < 116.45:
            return blend(src[round(116.06 * 24)], still, ease((t - 116.125) / 0.325))
        if t > 122.19:
            return blend(still, src[round(122.54 * 24)], ease((t - 122.19) / 0.32))
        return still
    return src[n]


# The full-frame practice overlay is applied after color correction.
last = None
for k, (a, b) in enumerate(cuts):
    for i in range(a + (11 if k == 3 else 0), b - (120 if k == 2 else 0)):
        f = image(i)
        if k and i - a < 8:
            f = blend(last, f, ease((i - a + 1) / 8))
        sys.stdout.buffer.write(f.tobytes())
    last = f
    if k == 2:
        for _ in range(324):
            sys.stdout.buffer.write(last.tobytes())
