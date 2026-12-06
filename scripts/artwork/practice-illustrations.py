"""Rebuild the language-neutral homepage WebPs with Pillow and DejaVu Sans."""
from math import cos, sin, pi
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parents[2] / "src/client/assets/home"
WIDTH, HEIGHT, SCALE = 768, 512, 2
PAPER, BACKGROUND = "#ffffff", "#f8faf9"
INK, EDGE, STAFF = "#4c625d", "#78908c", "#b3bfba"
GRID, SHADOW = "#e1e7e4", "#e9eeeb"
BLUE, GREEN, AMBER, PURPLE = "#37799c", "#557c53", "#b87a35", "#8061a0"
SUNG_IN_TUNE, SUNG_WRONG = "#00823d", "#dc203e"
FONT = ImageFont.truetype("DejaVuSans.ttf", 24 * SCALE)
CLEF = ImageFont.truetype(str(OUT.parents[3] / "node_modules/@coderline/alphatab/dist/font/Bravura.otf"), 38 * SCALE)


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


def part_mark(d, index, x, y, color):
    if index == 0:
        d.dot(x, y, 6, color)
    elif index == 1:
        d.box((x-6, y-6, x+6, y+6), color, radius=2)
    else:
        d.d.polygon([scaled(point) for point in ((x, y-8), (x+7, y+5), (x-7, y+5))], fill=color)


def speaker(d, x, y, color):
    d.line([(x-17, y-6), (x-10, y-6), (x-2, y-13), (x-2, y+13),
            (x-10, y+6), (x-17, y+6), (x-17, y-6)], color, 2)
    d.line([(x+4, y-7), (x+7, y-3), (x+8, y), (x+7, y+3), (x+4, y+7)], color, 2)
    d.line([(x+9, y-12), (x+14, y-7), (x+16, y), (x+14, y+7), (x+9, y+12)], color, 2)


def player_overview(t):
    d = Drawing()
    d.panel(48, 71, 505, 410)
    d.panel(571, 71, 149, 370)
    speaker(d, 645, 106, INK)
    d.line([(587, 129), (705, 129)], GRID, 1)
    parts = ((3, 4, 5, 5, 6, 5, 4), (1, 2, 3, 4, 4, 3, 2), (1, 1, 3, 2, 2, 1, 1))
    colors = (BLUE, GREEN, PURPLE)
    washes = ("#e9f3f7", "#edf4e9", "#f2edf6")
    active = int((t-.19)/1.14) if .19 <= t < 3.65 else -1
    progress = min(1, max(0, (t-.18)/4.06))
    x_values = (172, 226, 280, 334, 390, 444, 498)
    cursor_x = 164 + (518-164)*progress
    for row, (degrees, color, wash) in enumerate(zip(parts, colors, washes)):
        top = 147 + row * 97
        highlighted = active == row or t >= 4.05
        if highlighted:
            d.box((61, top-9, 538, top+78), wash, radius=7)
            d.box((582, top-9, 709, top+78), wash, radius=7)
        part_mark(d, row, 78, top+24, color)
        part_mark(d, row, 598, top+24, color)
        staff(d, 96, 529, top, (361,))
        if 0 < progress < 1:
            d.line([(cursor_x, top-4), (cursor_x, top+50)], "#7ca9bd", 1.7)
        d.d.text(scaled((114, top+29)), "\uE050", font=CLEF, fill=color, anchor="ms")
        for x, degree in zip(x_values, degrees):
            y = top + 50 - 5 * (degree-1)
            if degree == 1:
                d.line([(x-11, y), (x+10, y)], STAFF, 1)
            note(d, x, y, color, stem=23)
            d.number(x, top+64, degree, color)

        y = top+24
        level = (678, 682, 675)[row] + (-38, -25, -30)[row] * smooth((t-.29-row*1.14)/.66)
        left, right = 618, 696
        d.line([(left, y), (right, y)], STAFF, 2)
        d.line([(left, y), (level, y)], color, 3)
        d.box((level-6, y-10, level+6, y+10), PAPER, color, radius=4)

    d.line([(63, 427), (538, 427)], GRID, 1)
    d.d.polygon([scaled(point) for point in ((75, 443), (75, 459), (87, 451))], fill=BLUE)
    progress_x = 104 + 424 * progress
    d.line([(104, 451), (528, 451)], STAFF, 3)
    if progress > 0:
        d.line([(104, 451), (progress_x, 451)], BLUE, 4)
    d.dot(progress_x, 451, 5.5, PAPER, BLUE, 2)
    return d.finish()


EXERCISE_PITCHES = (8, 7, 5, 2, 4, 6, 7)


def exercise_score(d, positions, rhythm=False, trace=(), feedback=()):
    d.panel(82, 66, 604, 155)
    staff(d, 164, 643, 129, (372,))
    if len(trace) >= 2:
        d.line(trace, AMBER, 2.6)
    for index, (x, pitch) in enumerate(zip(positions, EXERCISE_PITCHES)):
        color = feedback[index] if feedback else INK
        note(d, x, 129 + 5 * pitch, color)
    if rhythm:
        for first, second in ((1, 2), (4, 5)):
            d.line([(positions[i]+6, 129+5*EXERCISE_PITCHES[i]-29) for i in (first, second)], INK, 4)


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
    starts = (195, 249, 308, 373, 448, 509, 568)
    ends = (*starts[1:], 619)
    target_y = tuple(292 + 12 * (pitch-2) for pitch in EXERCISE_PITCHES)
    # The fourth note is sung two staff steps below its target. Both plots
    # project the same take, so they show the same offset before the review.
    wrong = 3
    offsets = (2, -2, 1, 27, -2, 1, 2)
    progress = starts[0] + (ends[-1]-starts[0]) * min(1, max(0, (t-.18)/3.15))
    review = t >= 3.4
    graph_trace, score_trace = [], []
    for index, (left, right, y) in enumerate(zip(starts, ends, target_y)):
        if progress < left:
            break
        previous = target_y[index-1]+offsets[index-1] if index else y+offsets[index]
        for x in range(left, min(right, int(progress)+1)):
            drift = 1.6*sin(x*.13) + .6*sin(x*.31)
            sung_y = previous + (y+offsets[index]-previous)*smooth((x-left+1)/10) + drift
            graph_trace.append((x, sung_y))
            score_trace.append((x, 129+5*EXERCISE_PITCHES[index] + (sung_y-y)*5/12))

    colors = [SUNG_WRONG if index == wrong else SUNG_IN_TUNE for index in range(len(starts))] if review else ()
    exercise_score(d, starts, trace=score_trace, feedback=colors)
    d.panel(82, 239, 604, 202)
    microphone(d, 149, 320)
    for y in (287, 312, 337, 362, 387):
        d.line([(182, y), (625, y)], GRID, 1)
    d.line([(182, 282), (182, 391)], EDGE, 1)
    d.line([(372, 282), (372, 391)], GRID, 1)
    for left, right, y in zip(starts, ends, target_y):
        d.line([(left+2, y), (right-3, y)], GREEN, 3)

    if len(graph_trace) >= 2:
        d.line(graph_trace, AMBER, 3)
        if review:
            x = (starts[wrong] + ends[wrong]) // 2
            sung_y = dict(graph_trace)[x]
            for y in range(target_y[wrong]+4, int(sung_y)-3, 6):
                d.line([(x, y), (x, y+3)], SUNG_WRONG, 1.8)
            d.dot(x, sung_y, 4.5, PAPER, SUNG_WRONG, 2)
        elif progress < ends[-1]:
            d.line([(progress, 108), (progress, 193)], BLUE, 1)
            d.line([(progress, 279), (progress, 391)], BLUE, 1)
            d.dot(*score_trace[-1], 3.5, AMBER)
            d.dot(*graph_trace[-1], 4, AMBER)
    return d.finish()


def rhythm_practice(t):
    d = Drawing()
    targets = (195, 252, 281, 338, 412, 454, 535)
    offsets = (-15, 0, 12, 0, -12, 14, 0)
    review = t >= 3.98
    exercise_score(d, targets, rhythm=True)
    d.panel(82, 239, 604, 202)
    note(d, 131, 294, GREEN, stem=18)
    d.box((103, 366, 160, 416), "#edf4f3", EDGE, radius=9, width=1)
    playhead = 173 + 104 * min(4.05, max(0, t-.2))
    for y in (289, 337):
        d.line([(169, y), (638, y)], STAFF, 1)
    for x in (195, 281, 369, 454, 535, 621):
        d.line([(x, 263), (x, 352)], GRID, 1)
    if not review:
        d.line([(playhead, 258), (playhead, 354)], BLUE, 2)
    hand_offset = 0
    for x, offset in zip(targets, offsets):
        tap_x = x+offset
        age = (playhead-tap_x)/104
        d.dot(x, 289, 5, PAPER, GREEN if review else INK, 1)
        if age < 0 and not review:
            continue
        if not review:
            d.dot(tap_x, 337, 5, INK)
            if age < .25:
                hand_offset = max(hand_offset, 5 * (1 - age/.25))
                d.dot(tap_x, 337, 7 + 23 * age, None, BLUE, 1)
            continue
        color = GREEN if offset == 0 else AMBER
        d.line([(x, 292), (tap_x, 333)], color, 1.5)
        d.dot(tap_x, 337, 7, PAPER, color, 2)
        if offset == 0:
            d.line([(tap_x-3, 337), (tap_x-1, 340), (tap_x+4, 334)], color, 1.5)
        else:
            sign = 1 if offset > 0 else -1
            d.line([(tap_x+sign*3, 333), (tap_x-sign*2, 337), (tap_x+sign*3, 341)], color, 1.5)
    tap(d, 132, 386+hand_offset, BLUE if not review else EDGE)
    return d.finish()


def draw_stroke(d, points, progress, width, pen=False):
    if progress <= 0:
        return
    index = min(len(points)-1, max(1, int(progress * (len(points)-1))))
    d.line(points[:index+1], BLUE, width)
    if pen and progress < 1:
        x, y = points[index]
        d.d.polygon([scaled(point) for point in ((x, y), (x+5, y-9), (x+16, y-20), (x+20, y-16),
                                                (x+10, y-5))], fill=PAPER)
        d.line([(x, y), (x+5, y-9), (x+16, y-20), (x+20, y-16), (x+10, y-5), (x, y)], BLUE, 1.6)
        d.line([(x+13, y-17), (x+17, y-13)], BLUE, 1.3)


def every_device(t):
    d = Drawing()
    devices = ((60, 116, 333, 222), (414, 163, 172, 181), (607, 205, 101, 153))
    # The computer draws two strokes. The other screens receive each committed
    # stroke at the same moment, including while the next stroke is being drawn.
    source_circle = smooth((t-.28)/.91)
    source_underline = smooth((t-1.34)/.84)
    remote_circle = float(t >= 1.51)
    remote_underline = float(t >= 2.46)
    for index, (x, y, width, height) in enumerate(devices):
        d.panel(x, y, width, height)
        inset = (18, 12, 8)[index]
        frame = (x+inset, y+inset, x+width-inset, y+height-inset)
        d.box(frame, BACKGROUND, GRID, radius=4, width=1)
        padding = (15, 11, 6)[index]
        left, right = frame[0]+padding, frame[2]-padding
        area = right-left
        spacing = (8, 6, 4)[index]
        top = y + (71, 57, 52)[index]
        for line in range(5):
            line_y = top + line*spacing
            d.line([(left, line_y), (right, line_y)], STAFF, 1)
        for offset, step in enumerate((3, 2.5, 1.5, 2, 3)):
            note_x = left + area*(.13+.184*offset)
            d.dot(note_x, top+step*spacing, (5, 3.5, 2.7)[index], INK)
            d.line([(note_x+2, top+step*spacing), (note_x+2, top+step*spacing-(18, 13, 9)[index])], INK, 1)

        mark_x = left + area*(.13+2*.184)
        mark_y = top + 1.5*spacing
        radius = (18, 12, 8)[index]
        circle = [(mark_x+radius*cos(pi*.3+step*2*pi/48),
                   mark_y+radius*.83*sin(pi*.3+step*2*pi/48)) for step in range(49)]
        underline = [(left + area*(.63 + .29*step/32), top + spacing*(4.65 + .26*sin(pi*step/32)))
                     for step in range(33)]
        width_ink = (2.8, 2.2, 1.7)[index]
        draw_stroke(d, circle, source_circle if index == 0 else remote_circle, width_ink, pen=index == 0)
        draw_stroke(d, underline, source_underline if index == 0 else remote_underline, width_ink, pen=index == 0)
        if index == 0:
            d.line([(207, y+height), (193, y+height+28), (260, y+height+28), (246, y+height)], EDGE, 2)
            d.line([(186, y+height+28), (267, y+height+28)], EDGE, 2)
        else:
            d.line([(x+width*.4, y+height-6), (x+width*.6, y+height-6)], EDGE, 1)
    return d.finish()


def tiles(source, crop):
    image = Image.open(OUT / source)
    result = []
    time = 0
    for index in range(image.n_frames):
        image.seek(index)
        frame = image.convert("RGB")
        bounds = tuple(round(v * frame.size[i % 2]) for i,v in enumerate(crop))
        frame = frame.crop(bounds)
        frame.thumbnail((354, 214), Image.Resampling.LANCZOS)
        result.append((time, frame))
        time += image.info.get("duration", 80)/1000
    return result


def hero_overview():
    sequences = (
        tiles("shared-layers-animation.webp", (.19, .07, .83, .92)),
        tiles("player-overview-animation.webp", (.058, .13, .945, .955)),
        tiles("singing-practice-animation.webp", (.099, .112, .90, .88)),
        tiles("rhythm-practice-animation.webp", (.099, .112, .90, .88)),
    )
    covers = (
        tiles("shared-layers.webp", (.19, .07, .83, .92))[0][1],
        tiles("player-overview.webp", (.058, .13, .945, .955))[0][1],
        tiles("singing-practice.webp", (.099, .112, .90, .88))[0][1],
        tiles("rhythm-practice.webp", (.099, .112, .90, .88))[0][1],
    )

    def render(t):
        d = Drawing()
        d.image.paste("#e8f0ed", (0, 0, WIDTH*SCALE, HEIGHT*SCALE))
        for i, (clip, cover) in enumerate(zip(sequences, covers)):
            x, y = 15 + (i % 2)*373, 15 + (i // 2)*243
            d.box((x, y, x+365, y+240), BACKGROUND, "#cfddd8", radius=10, width=1)
            time = max(0, t-(.00, .18, .30, .34)[i])
            frame = next((frame for stamp, frame in reversed(clip) if stamp <= time), cover)
            if t >= 4.32:
                frame = cover
            bounds = scaled((x+(365-frame.width)/2, y+(240-frame.height)/2))
            d.image.paste(frame.resize((frame.width*SCALE, frame.height*SCALE), Image.Resampling.BICUBIC), bounds)
        return d.finish()
    return render


def write_webps(name, render):
    final = render(4.8)
    final.save(OUT / f"{name}.webp", quality=89, method=5)
    frame_time = 96
    frames = [render(frame * frame_time/1000) for frame in range(45)] + [final]
    frames[0].save(OUT / f"{name}-animation.webp", save_all=True, append_images=frames[1:],
                   duration=[frame_time] * 45 + [480], loop=1, quality=82, method=4, minimize_size=True)


if __name__ == "__main__":
    write_webps("player-overview", player_overview)
    write_webps("singing-practice", singing_practice)
    write_webps("rhythm-practice", rhythm_practice)
    write_webps("every-device", every_device)
    write_webps("feature-overview", hero_overview())
