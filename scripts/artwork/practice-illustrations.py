"""Rebuild the language-neutral homepage WebPs with Pillow and DejaVu Sans."""
from math import sin, pi
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parents[2] / "src/client/assets/home"
WIDTH, HEIGHT, SCALE = 768, 512, 2
PAPER, BACKGROUND = "#ffffff", "#f8faf9"
INK, EDGE, STAFF = "#4c625d", "#78908c", "#b3bfba"
GRID, SHADOW = "#e1e7e4", "#e9eeeb"
BLUE, GREEN, AMBER, PURPLE = "#37799c", "#557c53", "#b87a35", "#8061a0"
FONT = ImageFont.truetype("DejaVuSans.ttf", 26 * SCALE)


def scaled(values):
    return tuple(round(value * SCALE) for value in values)


class Drawing:
    def __init__(self):
        self.image = Image.new("RGB", (WIDTH * SCALE, HEIGHT * SCALE), BACKGROUND)
        self.d = ImageDraw.Draw(self.image)

    def line(self, points, color, width=2):
        self.d.line([scaled(point) for point in points], fill=color, width=round(width * SCALE), joint="curve")

    def box(self, bounds, fill=None, outline=None, radius=8, width=2):
        self.d.rounded_rectangle(scaled(bounds), radius * SCALE, fill=fill, outline=outline, width=width * SCALE)

    def dot(self, x, y, r, fill, outline=None, width=2):
        self.d.ellipse(scaled((x-r, y-r, x+r, y+r)), fill=fill, outline=outline, width=width * SCALE)

    def panel(self, x, y, w, h):
        self.box((x+3, y+4, x+w+3, y+h+4), SHADOW)
        self.box((x, y, x+w, y+h), PAPER, EDGE)

    def number(self, x, y, value, color):
        self.d.text(scaled((x, y)), str(value), font=FONT, fill=color, anchor="mm")

    def finish(self):
        return self.image.resize((WIDTH, HEIGHT), Image.Resampling.LANCZOS)


def smooth(value):
    value = max(0, min(1, value))
    return value * value * (3 - 2 * value)


def bar(d, x, y, color):
    d.line([(x, y), (x, y+40)], color, 1.5)


def staff(d, left, right, y, bars=()):
    for row in range(5):
        offset = y + 10 * row
        d.line([(left, offset), (right, offset)], STAFF, 1)
    for boundary in (*bars, right):
        bar(d, boundary, y, EDGE)


def note(d, x, y, color=INK, stem=29):
    d.d.ellipse(scaled((x-8, y-5, x+7, y+4)), fill=color)
    d.line([(x+6, y), (x+6, y-stem)], color, 2)


def repeat_arrow(d, left, right, y):
    d.line([(left, y+13), (left, y+5), (left+7, y), (right-7, y), (right, y+5), (right, y+12)], BLUE, 2)
    d.line([(right-6, y+7), (right, y+13), (right+6, y+7)], BLUE, 2)


def player_overview(t):
    d = Drawing()
    d.panel(86, 104, 434, 282)
    d.panel(542, 146, 142, 198)
    loop = t >= 1.92
    if loop:
        d.box((225, 168, 372, 319), "#e5eff2", "#bacfd3", radius=5, width=1)
        repeat_arrow(d, 228, 370, 147)

    parts = ((1, 2, 3, 5, 4, 4, 3, 2, 1), (3, 4, 4, 2, 3, 1, 1, 2, 3))
    for row, degrees in enumerate(parts):
        top = 191 + row * 86
        staff(d, 112, 494, top, (225, 372))
        for index, degree in enumerate(degrees):
            x = (136, 170, 204, 252, 295, 340, 401, 441, 472)[index]
            note(d, x, top + 35 - 5 * (degree-1))
            if row == 0 and t >= .96 + index * .055:
                d.number(x, top+63, degree, BLUE if 225 < x < 372 else INK)

    for index, (color, start, finish) in enumerate(((BLUE, 213, 226), (GREEN, 222, 263), (PURPLE, 240, 211))):
        x = 577 + 36 * index
        d.dot(x, 174, 4, color)
        d.line([(x, 195), (x, 296)], STAFF)
        handle = start + (finish-start) * smooth((t-.12-index*.22)/.6)
        d.line([(x, handle), (x, 296)], color)
        d.box((x-11, handle-5, x+11, handle+5), PAPER, color, radius=3)

    if 2.38 <= t < 4.3:
        x = 230 + 133 * (((t-2.38)/.94) % 1)
        d.line([(x, 175), (x, 315)], BLUE, 2)
        d.dot(x, 329, 4, BLUE)
    return d.finish()


def exercise_score(d, positions, rhythm=False):
    d.panel(109, 88, 550, 139)
    staff(d, 174, 625, 136, (372,))
    pitches = (8, 7, 5, 2, 4, 6, 7)
    for x, pitch in zip(positions, pitches):
        note(d, x, 136 + 5 * pitch)
    if rhythm:
        for first, second in ((1, 2), (4, 5)):
            d.line([(positions[i]+6, 136+5*pitches[i]-29) for i in (first, second)], INK, 4)


def microphone(d, x, y):
    d.box((x-7, y-13, x+7, y+7), PAPER, GREEN, radius=7)
    d.line([(x-12, y), (x-12, y+5), (x-9, y+11), (x-4, y+15), (x+4, y+15), (x+9, y+11), (x+12, y+5), (x+12, y)], GREEN)
    d.line([(x, y+15), (x, y+21)], GREEN)
    d.line([(x-7, y+21), (x+7, y+21)], GREEN)


def tap(d, x, y, color):
    d.line([(x-13, y+9), (x-14, y+2), (x-9, y+1), (x-5, y+6), (x-5, y-12),
            (x-2, y-16), (x+3, y-15), (x+4, y-3), (x+8, y-5), (x+13, y-1),
            (x+13, y+10), (x+8, y+18), (x-6, y+18), (x-13, y+9)], color)
    for dx, dy in ((-12, -15), (0, -25), (12, -15)):
        d.line([(x+dx*.72, y+dy*.84), (x+dx, y+dy)], color)


def singing_practice(t):
    d = Drawing()
    targets = ((195, 358), (249, 342), (308, 316), (373, 289), (448, 314), (509, 342), (568, 356))
    end_x = 619
    exercise_score(d, [x for x, _ in targets])
    d.panel(109, 247, 550, 170)
    microphone(d, 149, 320)
    for y in (287, 312, 337, 362, 387):
        d.line([(182, y), (625, y)], GRID, 1)
    bar(d, 182, 283, EDGE)
    d.line([(182, 323), (182, 391)], EDGE, 1)
    d.line([(372, 282), (372, 391)], GRID, 1)
    steps = (*targets, (end_x, 356))
    for (x, y), (following, _) in zip(steps, steps[1:]):
        d.line([(x+2, y), (following-3, y)], GREEN, 3)

    progress = 194+(end_x-194)*smooth((t-.16)/3.8)
    points = []
    pitch_offsets = (4, -3, 1, -5, 5, -4, 2)
    for x in range(194, int(progress)+1, 2):
        index = max(i for i, (start, _) in enumerate(targets) if start <= x) if x >= targets[0][0] else 0
        start, y = targets[index]
        previous = targets[index-1][1] + pitch_offsets[index-1] if index else y+10
        transition = smooth((x-start+5)/12)
        contour = previous+(y+pitch_offsets[index]-previous)*transition + 3*sin(x*.11) + 1.2*sin(x*.27)
        points.append((x, contour))
    if len(points) >= 2:
        d.line(points, AMBER, 3)
        if t < 4.16:
            d.line([(progress, 279), (progress, 391)], AMBER, 1)
            d.dot(*points[-1], 4, AMBER)
    return d.finish()


def rhythm_practice(t):
    d = Drawing()
    targets = (194, 252, 279, 337, 398, 429, 497)
    offsets = (-18, 6, 17, 0, -14, 13, 0)
    exercise_score(d, targets, rhythm=True)
    d.panel(109, 247, 550, 170)
    note(d, 149, 297, GREEN, stem=17)
    tap(d, 149, 354, BLUE)
    for y in (292, 353):
        d.line([(182, y), (624, y)], STAFF, 1)

    for index, (x, offset) in enumerate(zip(targets, offsets)):
        d.dot(x, 292, 5, GREEN)
        d.line([(x, 307), (x, 345)], GRID, 1)
        if t >= .46 + .46 * index:
            color = AMBER if abs(offset) >= 10 else BLUE
            d.line([(x, 300), (x+offset, 345)], color, 1.5)
            d.dot(x+offset, 353, 7, PAPER, color)
            tap_age = t - (.46 + .46 * index)
            if tap_age < .32:
                d.dot(x+offset, 353, 8+17*tap_age, None, color, 1)

    return d.finish()


def write_webps(name, render):
    final = render(4.8)
    final.save(OUT / f"{name}.webp", quality=90, method=6)
    frames = [render(frame * .08) for frame in range(54)] + [final]
    frames[0].save(OUT / f"{name}-animation.webp", save_all=True, append_images=frames[1:],
                   duration=[80] * 54 + [480], loop=1, quality=82, method=6, minimize_size=True)


if __name__ == "__main__":
    write_webps("player-overview", player_overview)
    write_webps("singing-practice", singing_practice)
    write_webps("rhythm-practice", rhythm_practice)
