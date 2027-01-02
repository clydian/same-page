"""Composite the approved 24 fps cut. t is plate time, w includes the 36-frame hold."""

import json
import subprocess as sp
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

W, H = 680, 908

m = json.loads(Path("rhythm/meta.json").read_text())
ts = np.array(m["times"]) - m["start"]


def ease(x):
    x = min(1, max(0, x))
    return x * x * (3 - 2 * x)


def blend(a, b, x):
    return Image.blend(a, b, ease(x))


@lru_cache(110)
def frame(k):
    if isinstance(k, int):
        return Image.open(f"rhythm/{k}.jpg").convert("RGB").resize((W, H), 1)
    a = Image.open(k + ".png").convert("RGB").resize((W, H), 1)
    if k in ["on", "mc", "fc", "back", "muted", "练习设置"]:
        u = frame("org62.8").copy()
        u.paste(frame("player").crop((0, 0, 680, 73)), (0, 0))
        u.paste(frame("player").crop((0, 833, 680, 908)), (0, 833))
        box = {"on": (41, 211, 538, 836), "练习设置": (41, 504, 538, 836)}.get(
            k, (41, 15, 538, 836)
        )
        mask = Image.new("L", a.size)
        ImageDraw.Draw(mask).rounded_rectangle(box, 19, 255)
        u.paste(
            (0, 0, 0),
            (0, 0, W, H),
            mask.filter(ImageFilter.GaussianBlur(17)).point(lambda x: int(x * 0.21)),
        )
        u.paste(a, (0, 0), mask)
        a = u
    if k in ["qs", "qt", "qb"]:
        b = frame("org146")
        a.paste(b.crop((0, 57, 680, 700)), (0, 69))
        a.paste(b.crop((0, 690, 680, 710)), (0, 689))
    return a


def play(k, t):
    if k == "live":
        i = max(0, int(np.searchsorted(ts, (t - 173) * 1000 + 16)) - 1)
        a = frame(i)
        if t >= 181.05:
            a = blend(a, frame("rhythm/result"), (t - 181.05) * 8)
        return a
    if k == "audio":
        a = frame("mp31").copy()
        d = ImageDraw.Draw(a)
        u = min(1, max(0, (t - 101.4) / 3.19))
        x = 76 + 528 * u
        d.rectangle((65, 552, 615, 587), "white")
        d.rounded_rectangle((72, 566, 611, 574), 4, "#e1e2df")
        d.line((76, 570, x, 570), "#35564c", 5)
        d.ellipse((x - 7, 563, x + 7, 577), "#35564c")
        d.rectangle((278, 521, 401, 543), "white")
        d.text(
            (340, 530),
            f"0:0{int(3.19 * u)} / 0:03",
            fill="#64706e",
            font=ImageFont.truetype(
                "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 13
            ),
            anchor="mm",
        )
        return a
    if k == "personal":
        a = frame("edt").copy()
        a.paste(frame("tenor").crop((0, 0, W, 80)), (0, 0))
        ImageDraw.Draw(a).ellipse((344, 555, 381, 589), outline="#52763a", width=3)
        return a
    a = frame(k)
    if k in ("doc", "choose"):
        s, dt, z, cx, cy = {
            "doc": (105, 4, 0.11, 115, 290),
            "choose": (14, 1.4, 0.13, 110, 436),
        }[k]
        z *= ease((t - s) / dt)
        if z > 0:
            a = zoom(a, 1 + z, cx, cy)
    return a


mask = Image.new("L", (W, H))
ImageDraw.Draw(mask).rounded_rectangle((0, 0, W - 1, H - 1), 17, 255)


@lru_cache(None)
def caption(s):
    a = Image.new("RGB", (1080, 168), "#F9F8F3")
    d = ImageDraw.Draw(a)
    lines = s.split("|")
    for j, l in enumerate(lines):
        d.text(
            (540, 86 + (j - (len(lines) - 1) * 0.5) * 68),
            l,
            font=ImageFont.truetype(
                "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 46, index=2
            ),
            fill="#0B4C50",
            anchor="mm",
        )
    return a.resize((720, 112), 1)


def zoom(a, z, cx, cy):
    f = 1 - 1 / z
    return a.resize(
        (W, H),
        Image.Resampling.BICUBIC,
        box=(cx * f, cy * f, W - (W - cx) * f, H - (H - cy) * f),
    )


def label(d, xy, txt, col, sz):
    d.text(
        xy,
        txt,
        fill=col,
        font=ImageFont.truetype(
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", sz, index=2
        ),
        anchor="mm",
    )


@lru_cache(None)
def notes(k, many=False):
    a = Image.open(k + ".png").convert("RGB").resize((W, H), 1)
    d = ImageDraw.Draw(a)
    label(d, (183, 209), "看指挥", "#9b214d", 22)
    if k.startswith("no") or k == "show":
        return a
    d.ellipse((344, 555, 381, 589), outline="#52763a", width=4)
    d.line([(278, 648), (311, 645), (349, 643), (378, 643)], fill="#991828", width=4)
    if many:
        d.ellipse((481, 248, 517, 281), outline="#3566a6", width=4)
        d.line((170, 502, 257, 498), fill="#8a5a13", width=4)
        d.ellipse((420, 716, 450, 749), outline="#75529b", width=4)
    return a


@lru_cache(None)
def player(k):
    a = frame("org62.8").copy()
    if k in ["clean", "off"]:
        for row in [
            [
                (140, 47),
                (219, 54),
                (296, 47),
                (376, 41),
                (481, 47),
                (559, 54),
                (638, 47),
            ],
            [
                (140, 202),
                (219, 209),
                (296, 202),
                (376, 196),
                (481, 202),
                (559, 209),
                (638, 202),
            ],
            [
                (140, 312),
                (219, 312),
                (296, 305),
                (376, 296),
                (481, 305),
                (559, 312),
                (638, 312),
            ],
            [
                (140, 435),
                (219, 442),
                (296, 449),
                (376, 455),
                (481, 449),
                (559, 442),
                (638, 435),
            ],
        ]:
            for x, y in row:
                x = 55 + x // 2
                y = 122 + y // 2
                a.paste(a.crop((x + 8, y - 6, x + 16, y + 6)), (x - 4, y - 6))
    for box in [(0, 0, 680, 73), (0, 833, 680, 908)]:
        a.paste(frame("player").crop(box), box[:2])
    if k in ["off", "on", "mc", "fc", "back", "muted"]:
        b = frame("练习设置" if k == "off" else k)
        box = {"off": (41, 506, 538, 835), "on": (41, 212, 538, 835)}.get(
            k, (41, 16, 538, 835)
        )
        mask = Image.new("L", a.size)
        ImageDraw.Draw(mask).rounded_rectangle(box, 18, 255)
        a.paste(
            (0, 0, 0),
            (0, 0, W, H),
            mask.filter(ImageFilter.GaussianBlur(17)).point(lambda x: int(x * 0.21)),
        )
        a.paste(b, (0, 0), mask)
    return a


@lru_cache(None)
def title(txt):
    a = Image.new("RGB", (720, 80), (239, 241, 232))
    label(ImageDraw.Draw(a), (360, 39), txt, "#042e2b", 37)
    return a


def shot(k, t):
    if k in ["page", "edt", "choose", "tenor", "personal", "again"]:
        a = play(k, t).copy()
        if k not in ["choose", "again"]:
            label(ImageDraw.Draw(a), (183, 209), "看指挥", "#9b214d", 22)
        return a
    if k == "keyboard":
        n = round(t * 24)
        name = next(
            (
                name
                for lo, name in [(956, "C4"), (973, "D4"), (990, "E4"), (1006, "G4")]
                if lo <= n < lo + 12
            ),
            "up",
        )
        a = notes("demo/" + name)
        if name != "up":
            a = a.copy()
            d = ImageDraw.Draw(a, "RGBA")
            cx = {"C4": 37, "D4": 87, "E4": 138, "G4": 239}[name]
            d.ellipse(
                (cx - 11, 831, cx + 11, 853),
                fill=(6, 90, 85, 130),
                outline=(4, 72, 61, 200),
                width=2,
            )
        return a
    if k == "rr":
        return frame("demo/rank")
    if k == "board":
        return zoom(frame("demo/rh"), 1 + 0.055 * ease((t - 184.4) / 1.7), 310, 204)
    if k == "opening":
        return zoom(
            frame("library/catalog"), 1 + 0.15 * ease((t - 131.7) / 1.62), 84, 112
        )
    if k == "all":
        return notes("page", True)
    if k in ["show", "no女高音", "no女低音", "no男低音"]:
        return notes(k)
    if k == "final":
        return zoom(notes("page"), 1 + 0.19 * ease((t - 30.08) / 1.6), 375, 295)
    if k == "tool":
        return notes("page")
    if k == "float":
        return notes(k)
    if k in ["off", "clean", "on", "fc", "mc", "muted", "back"]:
        return player(k)
    if k == "marked":
        return zoom(
            player("yes"),
            1 + 0.62 * ease((t - 60.6) / 1.6) * (1 - ease((t - 62.45) / 0.88)),
            170,
            199,
        )
    if k == "rhythm":
        a = play("live", t)
        return zoom(
            a,
            1 + 0.04 * ease((t - 172.7) / 2.2) * (1 - ease((t - 180.25) / 0.8)),
            315,
            841,
        )
    if k == "saved":
        a = frame("offlineB").copy()
        f = ease((t - 110.25) / 1.2)
        d = ImageDraw.Draw(a, "RGBA")
        for cy in [194, 286, 473]:
            d.ellipse(
                (553, cy - 21, 597, cy + 21),
                outline=(10, 112, 95, int(165 * f)),
                width=3,
            )
        return zoom(a, 1 + 0.08 * f, 350, 362)
    if k.startswith("r/"):
        name = k[2:]
        a = frame("demo/links") if name == "attachments" else frame("library/" + name)
        if name in ["catalog", "opened"]:
            return zoom(a, 1.15, 84, 112)
        if name == "attachments":
            return zoom(a, 1 + 0.28 * ease((t - 92.6) / 1.6), 92, 525)
        if name in ["mat", "folder"]:
            return zoom(a, 1.10, 123, 142)
        if name == "pdf":
            return zoom(a, 1 + 0.04 * ease((t - 128.35) / 1.4), 260, 300)
        return a
    return play(k, t)


# Plate time (seconds) and screen state. None reveals the recorded plate.
C = [
    (9.38, "r/library"),
    (11.32, "page"),
    (13.23, "edt"),
    (14.38, "choose"),
    (16.55, "tenor"),
    (17.45, None),
    (20.82, "again"),
    (22.45, "personal"),
    (23.32, None),
    (25.65, "all"),
    (26.99, "show"),
    (27.84, "no女高音"),
    (28.38, "no女低音"),
    (28.93, "no男低音"),
    (29.98, "final"),
    (33.38, "tool"),
    (34.14, "float"),
    (38.96, "keyboard"),
    (43.35, None),
    (53.42, "tool"),
    (55.58, None),
    (57.64, "clean"),
    (58.56, "off"),
    (59.47, "on"),
    (60.52, "marked"),
    (63.3, None),
    (69.43, "mc"),
    (71.2, "fc"),
    (74.87, None),
    (81.41, "back"),
    (83.33, "muted"),
    (86.47, None),
    (89.8, "r/library"),
    (92.5, "r/attachments"),
    (98.68, "mp3"),
    (101.41, "audio"),
    (104.47, "mp32"),
    (105, "doc"),
    (109.58, "saved"),
    (115.06, "r/mat"),
    (121.39, "r/folder"),
    (124.43, "r/list"),
    (127.2, "r/export"),
    (128.22, "r/pdf"),
    (131.4, "opening"),
    (133.32, "r/catalog"),
    (135.6, "r/opened"),
    (137.24, "qs"),
    (139.4, "qt"),
    (141.86, "qb"),
    (144.06, None),
    (168.96, "rr"),
    (170.25, "rhythm"),
    (182.29, "rr"),
    (184.24, "board"),
    (190.59, None),
]

# Touches in screen-local pixels.
T = [
    (11.14, 123, 445),
    (13, 532, 41),
    (14.2, 209, 808),
    (16.37, 148, 518),
    (22.28, 157, 669),
    (26.84, 586, 42),
    (27.7, 627, 589),
    (28.23, 627, 667),
    (28.79, 627, 823),
    (29.81, 639, 311),
    (34, 43, 808),
    (38.82, 42, 601),
    (55.39, 639, 812),
    (58.4, 507, 874),
    (59.34, 495, 729),
    (71, 479, 204),
    (83.16, 419, 455),
    (92.33, 461, 447),
    (98.5, 220, 575),
    (101.27, 340, 472),
    (121.18, 165, 292),
    (124.24, 189, 238),
    (127, 647, 179),
    (128.05, 508, 390),
    (135.44, 124, 116),
    (137.11, 165, 193),
    (139.17, 150, 746),
    (141.67, 522, 804),
    (143.86, 353, 872),
    (184.09, 203, 126),
]
capset = [
    (57.87, "打开首调，音符旁边就会|自动标出对应的音级"),
    (63.42, "试听  01     ·     四声部合奏"),
    (121.26, "准备音乐会的时候"),
    (123.02, "还可以把演出要唱的歌|整理成一份曲目单"),
    (126.72, "按演出顺序"),
    (128.08, "一键合并导出成一份 PDF"),
    (131.46, "排练时没把握的地方"),
]


def compose(im, t):
    j = sum(x <= t for x, k in C) - 1
    if j < 0:
        return im
    x, k = C[j]
    prev = C[j - 1][1] if j else None
    dt = 0.09 if 39.6 < x < 42.8 or 27.5 < x < 29 else 0.23
    if k or t - x < dt:
        bg = im.crop((20, 176, 700, 1084))
        a = shot(k, t) if k else bg
        if t - x < dt:
            a = blend(shot(prev, t) if prev else bg, a, (t - x) / dt)
        for st, px, py in T:
            if abs(t - st) < 0.174:
                a = a.copy()
                d = ImageDraw.Draw(a, "RGBA")
                v = 1 - abs(t - st) / 0.174
                r = 18 + 10 * (1 - v)
                d.ellipse(
                    (px - r, py - r, px + r, py + r),
                    fill=(226, 174, 96, int(60 * v)),
                    outline=(159, 100, 34, int(215 * v)),
                    width=3,
                )
        im.paste(a, (20, 176), mask)
    if 74.7 <= t < 81.55:
        cc = caption("男高音 75%    ·    其他声部 25%")
        if t < 74.86:
            cc = blend(
                caption("可以把它的音量调高，其他声部调低"), cc, (t - 74.7) / 0.16
            )
        if t > 81.31:
            cc = blend(
                cc, caption("熟悉以后，试着把自己的声部静音"), (t - 81.31) / 0.16
            )
        im.paste(cc, (0, 1104))
    if 57.55 <= t < 69.84:
        a = title("自动标注音级")
        if t < 58.03:
            a = blend(title("从 PDF 打开练习谱"), a, (t - 57.78) * 5)
        if t > 69.4:
            a = blend(a, title("把自己的声部调高"), (t - 69.4) * 5)
        im.paste(a, (0, 88))
    if 57.87 <= t < 63.67 or 121.26 <= t < 131.68:
        j = sum(x <= t for x, s in capset) - 1
        x, s = capset[j]
        a = caption(s)
        if t - x < 0.16:
            a = blend(
                caption(
                    {
                        0: "有了配套的 MusicXML 文件|就能播放乐谱",
                        2: "详细版排练笔记的链接、春节的合照|都可以放进「全团资料」",
                    }.get(j, capset[j - 1][1])
                ),
                a,
                (t - x) / 0.16,
            )
        im.paste(a, (0, 1104))
    return im


def generate(im, t, w):
    im = compose(im, t)
    if 136.69 <= w < 139.66:
        a = caption("合谱里，还有专门的视唱练习。")
        if w < 136.85:
            a = blend(caption("回家多听几遍，多唱几遍，就熟了"), a, (w - 136.69) / 0.16)
        if w > 139.37:
            a = blend(a, caption("选好自己的声部"), (w - 139.37) / 0.16)
        im.paste(a, (0, 1104))
        im.paste(title("视唱练习"), (0, 88))
        if 136.83 <= w < 138.74:
            a = frame("library/opened")
            im.paste(
                zoom(
                    a,
                    1.15
                    + 0.17 * ease((w - 136.83) / 1.3) * (1 - ease((w - 138.2) / 0.54)),
                    84,
                    112,
                ),
                (20, 176),
                mask,
            )
    return im


if __name__ == "__main__":
    p = sp.Popen(
        [
            "ffmpeg",
            "-v",
            "error",
            "-threads",
            "3",
            "-i",
            "plates.mkv",
            "-filter_threads",
            "2",
            "-vf",
            "scale=in_color_matrix=bt709",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-",
        ],
        stdout=sp.PIPE,
    )
    for n in range(4686):
        im = Image.frombytes("RGB", (720, 1280), p.stdout.read(720 * 1280 * 3))
        if n == 137 * 24:
            for j in range(36):
                sys.stdout.buffer.write(
                    generate(im.copy(), 137, 137 + j / 24).tobytes()
                )
        sys.stdout.buffer.write(
            generate(im, n / 24, n / 24 + (1.5 if n >= 3288 else 0)).tobytes()
        )
        if n % 480 == 0:
            print(n, file=sys.stderr)
    if p.wait() != 0:
        sys.exit("Could not decode all plates")
