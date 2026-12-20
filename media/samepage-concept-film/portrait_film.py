"""Portrait edit of the Same Page film. Reuses the horizontal edit's scenes and mix."""
from functools import cache
from math import cos, pi, sin

import cairo
import numpy as np
from PIL import Image

import film_config as cfg
import linefilm as film
from linefilm import Brush, COLORS, INK, MUTED, PAPER, PITCH_FEEDBACK, SAGE, SEAM
from linefilm import anim, blend, clamp

W, H = 720, 1280
MID = W / 2
OPENING_X, OPENING_Y = -280, 240
CONDUCTOR = (MID, 675, 1.33)
SEATS = tuple((MID + 289 * sin(a), 350 + 365 * (1 - cos(a)))
              for a in ((i - 3.5) * .305 for i in range(8)))
PAIR_LAYOUT = {2: (208, 410), 3: (512, 410), 4: (208, 704), 5: (512, 704)}
FULL_SINGER = .60
PAIR_SINGER = 1.16
TOOLS_POS = ((94, 164), (394, 164), (94, 446), (394, 446))
TOOL_SCALE = 1.03
PLAY_STAFF = (160, 349, 495, 11)
PRACTICE_STAFF = (68, 453, 584, 14)
PRACTICE_GRAPH = (68, 626, 584, 197)
GRID_CENTERS = ((180, 420), (540, 420), (180, 814), (540, 814))
GRID_PIVOTS = (550, 652, 615, 609)
GRID_SCALES = (.43, .38, .43, .43)
GRID_STARTS = ((-35, 398), (755, 396), (-72, 900), (MID, 609))
ICON_SCALE = .67
ICON_X, ICON_Y = MID - 256 * ICON_SCALE, 327


def layouts(focus):
    people = []
    for i, (x, y) in enumerate(SEATS):
        if i in PAIR_LAYOUT:
            px, py = PAIR_LAYOUT[i]
            people.append((blend(x, px, focus), blend(y, py, focus),
                           blend(FULL_SINGER, PAIR_SINGER, focus)))
        else:
            people.append((x, y, FULL_SINGER))
    return tuple(people)


def score_anchor(singer, x, y):
    sx, sy, k = singer
    px, py = film.score_point(x, y)
    return sx + k * px, sy + k * py


def ensemble(g, t, *, recap=False, conductor=True):
    focus = 0. if recap else anim(t, *film.FOCUS)
    author = 0. if recap else anim(t, *film.PUSH_IN) * (1 - anim(t, *film.PULL_OUT))
    people = layouts(focus)
    zoom = blend(1., 1.88, author)
    hold = 1 - anim(focus, .08, .72)
    chorus = 1 - anim(author, .50, .91)
    arrived = recap or t >= film.TUTTI[2]
    ink_settled = 1. if recap else anim(t, film.TUTTI[2], film.TUTTI[2] + .4)
    with g.move(MID, 626, zoom, -.015 * author):
        with g.move(-MID, -blend(626, 730, author)):
            if not recap:
                start, end = film.TEAM_TRANSFER_START, film.TUTTI[2]
                if start < t < end + .15:
                    for i, seat in enumerate(people):
                        tail = score_anchor(CONDUCTOR, -58 if i < 4 else 58, 56)
                        landing = score_anchor(seat, 29, 84)
                        film.transfer(g, t, start, end, tail, landing, INK, bend=18.)
            for i, seat in enumerate(people):
                role = i // 2 + 1
                alpha = chorus if i in PAIR_LAYOUT else hold * chorus
                if not alpha:
                    continue
                local, pen = film.section_mark(i, role, t, recap)
                personal = None if recap else film.PERSONAL_NOTES.get(i)
                hit = 0.
                if not recap and role in film.PART_NOTES:
                    span = film.PART_NOTES[role][0]
                    hit = film.receipt(t, span[1] + .065 if pen else span[2] + .12)
                with g.opacity(alpha):
                    film.singer(g, *seat, role, i + 1, t, arrived, local, pen,
                                ink_settled, hit, personal)
            if conductor and hold:
                with g.opacity(hold):
                    write = 1. if recap else anim(t, *film.TUTTI[:2])
                    film.singer(g, *CONDUCTOR, 0, 0, t, write,
                                pen=None if recap else (film.TUTTI, film.ROUND))
            if not recap:
                for role, (span, _, writer) in film.PART_NOTES.items():
                    start, end = span[1] + .038, span[2]
                    if start < t < end + .15:
                        other = writer - 1 if writer % 2 else writer + 1
                        side = 1 if writer < other else -1
                        tail = score_anchor(people[writer], side * 55, 55)
                        landing = score_anchor(people[other], -side * 55, 55)
                        film.transfer(g, t, start, end, tail, landing, COLORS[role], bend=15.)
                labels = anim(t, *film.TEAM_CAPTION[:2])
                until_private = 1 - anim(t, film.PART_CAPTION[2] + .04, film.STAR_TIME[0] - .13)
                for i, name in enumerate(film.VOICE_NAMES):
                    alpha = labels * (until_private if i in (1, 2) else hold)
                    if alpha:
                        x0, y0, k = people[2 * i]
                        x1, y1, _ = people[2 * i + 1]
                        with g.opacity(alpha):
                            g.text((x0 + x1) / 2, min(y0, y1) - 72 * k - 20,
                                   name, blend(26, 33, focus), COLORS[i + 1],
                                   'mi-medium', 'center', .6)
    if not recap:
        for span, copy in film.NOTE_CAPTIONS:
            alpha = anim(t, *span[:2]) * (1 - anim(t, *span[2:]))
            if alpha:
                with g.opacity(alpha):
                    g.text(MID, 995, copy, 44, INK, 'mi-medium', 'center', 1.)


@cache
def opening_paths():
    ox, oy, ok = film.CONDUCTOR
    nx, ny, nk = CONDUCTOR
    return tuple((tuple((x + OPENING_X, y + OPENING_Y) for x, y in start),
                  tuple((nx + (x - ox) * nk / ok, ny + (y - oy) * nk / ok) for x, y in end))
                 for start, end in film.opening_book_paths())


def opening(g, t):
    if t < film.BRIDGE_START:
        with g.move(OPENING_X, OPENING_Y):
            film.title_card(g, t)
        return
    logo = 1 - anim(t, film.BRIDGE_START, film.BRIDGE_START + .13)
    appear = anim(t, film.INTRO_LENGTH - .29, film.INTRO_LENGTH)
    if appear:
        with g.opacity(appear):
            ensemble(g, 0., conductor=False)
    if logo:
        mx, my, scale = film.OPENING_MARK
        with g.move(mx + OPENING_X, my + OPENING_Y, scale):
            g.c.set_source_surface(film.mark_surface(), 0, 0)
            g.c.paint_with_alpha(logo)
    conductor = anim(t, film.INTRO_LENGTH - .12, film.INTRO_LENGTH)
    if conductor:
        with g.opacity(conductor):
            film.singer(g, *CONDUCTOR, 0, 0, 0., 0.)
    progress = anim(t, film.BRIDGE_START + .075, film.INTRO_LENGTH - .105)
    for i, (start, end) in enumerate(opening_paths()):
        stroke = [(blend(x, nx, progress), blend(y, ny, progress))
                  for (x, y), (nx, ny) in zip(start, end)]
        g.line(stroke, INK, blend(1.35, 3.3 if i < 2 else 1.9, progress),
               (1 - logo) * (1 - conductor))


def playback(g, t, *, recap=False):
    if not recap:
        g.text(65, 245, cfg.PLAY_TITLE, 46, INK, 'mi-medium')
    x, y, width, space = PLAY_STAFF
    progress = clamp((t - film.PLAY_FIRST) / (8 * film.PLAY_STEP))
    active = t >= film.PLAY_FIRST
    live = progress * 8
    lift = anim(t, *film.FADER)
    show_degree = anim(t, *film.DEGREES_ON)
    g.text(65, 304, cfg.DEGREES_LABEL, 26, INK, 'mi-medium', tracking=.4)
    g.line(((585, 304), (634, 304)), INK, 20, .13 + .48 * show_degree)
    g.dot(blend(588, 631, show_degree), 304, 8, INK, .39 + .61 * show_degree)
    if show_degree:
        with g.opacity(show_degree):
            g.text(557, 304, '1 = C', 20, MUTED, 'mi-regular', 'right')
    spacing = 99
    if lift:
        g.line(((x - 8, y + spacing * 2 + 21), (x + width + 2, y + spacing * 2 + 21)),
               COLORS[3], 63, .088 * lift)
    inset = 4.4 * space + 5
    cell = (width - inset) / 8
    cursor = blend(x + inset + cell * .5, x + width - cell * .5 + 19,
                   clamp((live - .14) / 7.87))
    for i, voice in enumerate(film.VOICES):
        yy = y + i * spacing
        color = COLORS[i + 1]
        g.text(x - 17, yy + 22, film.VOICE_NAMES[i], 23, color, 'engbold', 'right')
        if active:
            g.line(((cursor, yy - 7), (cursor, yy + 52)), INK, 1.85, .74)
        heads = [INK] * len(voice)
        if active:
            heads[min(7, int(live))] = color
        notes = film.staff(g, x, yy, width, space, voice, bass=i == 3,
                           octave_down=i == 2, head_colors=heads)
        for j, ((px, _), midi) in enumerate(zip(notes, voice)):
            cue = film.DEGREES_ON[0] + j * .067
            reveal = anim(t, cue, cue + .16)
            if reveal:
                degree = (0, 2, 4, 5, 7, 9, 11).index(midi % 12) + 1
                with g.opacity(reveal):
                    g.text(px, yy + 70 + 4 * (1 - reveal), str(degree),
                           22, color, 'mi-medium', 'center')
    g.line(((94, 772), (653, 772)), SEAM, 1.8)
    knob = blend(94, 653, progress)
    g.line(((94, 772), (knob, 772)), INK, 2.15)
    g.dot(knob, 772, 3.9, INK)
    if 0. < progress < 1.:
        for px in (66, 73):
            g.line(((px, 765), (px, 779)), INK, 1.6)
    else:
        g.path((('M', 64, 765), ('L', 64, 779), ('L', 76, 772), ('Z',)), INK, 1.4)
    g.text(65, 853, cfg.LEVELS_LABEL, 28, INK, 'mi-medium')
    for i, name in enumerate(film.VOICE_NAMES):
        col, row = i % 2, i // 2
        tx, ty = 65 + col * 308, 910 + row * 66
        color = COLORS[i + 1]
        emphasis = lift if i == 2 else 0.
        g.text(tx, ty, name, 22 + 3 * emphasis, color, 'engbold')
        left, right = tx + 106, tx + 268
        fx = blend(left, right, film.level(i, t))
        g.line(((left, ty), (right, ty)), SEAM, 2.2)
        g.line(((left, ty), (fx, ty)), color, 2.7 + emphasis)
        radius = 6.3 + 2.7 * emphasis
        g.oval(fx, ty, radius, radius, color, 1.9, color if emphasis > .5 else PAPER)


def practice(g, t, *, recap=False):
    if not recap:
        g.text(68, 297, cfg.PRACTICE_TITLE, 46, INK, 'mi-medium')
    x, y, w, space = PRACTICE_STAFF
    count = len(film.THEME)
    progress = clamp((t - film.SING_FIRST) / (film.SING_STEP * count))
    current = min(count - 1, int(progress * count)) if progress else -1
    wrong = film.SING_FIRST + film.SING_STEP * film.FLAT_NOTE
    warning = anim(t, wrong + .13, wrong + .28)
    inks = [PITCH_FEEDBACK if i == film.FLAT_NOTE and warning else SAGE if i < current else INK
            for i in range(count)]
    notes = film.staff(g, x, y, w, space, film.THEME, head_colors=inks)
    if 0 < progress < 1:
        cursor = notes[current][0]
        g.line(((cursor, y - 20), (cursor, y + 68)), INK, 1.87, .74)
    if warning:
        px, py = notes[film.FLAT_NOTE]
        with g.opacity(warning):
            g.oval(px, py, 14.5, 13, PITCH_FEEDBACK, 2.35)
            g.line(((px, py - 17), (px, py - 39)), PITCH_FEEDBACK, 1.75)
            g.text(px, py - 64, cfg.PITCH_LABEL, 37, PITCH_FEEDBACK, 'mi-medium', 'center')
    film.graph(g, *PRACTICE_GRAPH, t, 'practice')


def tools_stage(g, t, *, recap=False, pitch_trace=True):
    if not recap:
        g.text(72, 304, cfg.TOOLS_TITLE, 44, INK, 'mi-medium')
    panels = zip(cfg.TOOL_LABELS, (film.keyboard_tool, film.glossary_tool,
                                  lambda g, t: film.pitch_tool(g, t, pitch_trace),
                                  film.metronome_tool))
    exits = (*film.TOOL_ENTRIES[1:], film.BEAT_FIRST + film.BEAT_STEP + .035)
    for (x, y), (title, draw), enter, leave in zip(TOOLS_POS, panels, film.TOOL_ENTRIES, exits):
        appear = anim(t, enter, enter + .21)
        if appear:
            focus = anim(t, enter + .03, enter + .16) * (1 - anim(t, leave - .095, leave))
            with g.opacity(appear), g.move(x, y + 16 * (1 - appear), TOOL_SCALE):
                film.tool_card(g, focus)
                g.text(0, 254, title, 32, INK, 'mi-medium')
                draw(g, t)


def grid_point(index, x, y):
    cx, cy = GRID_CENTERS[index]
    k = GRID_SCALES[index]
    return cx + k * (x - MID), cy + k * (y - GRID_PIVOTS[index])


def icon_point(x, y):
    return ICON_X + ICON_SCALE * x, ICON_Y + ICON_SCALE * y


@cache
def book_paths():
    circle = [grid_point(0, *score_anchor(CONDUCTOR, x, y)) for x, y in film.ROUND]
    x, y, w, space = PLAY_STAFF
    staff_line = (grid_point(1, x + w, y + 2 * 99 + 2 * space),
                  grid_point(1, x, y + 2 * 99 + 2 * space))
    x, y, w, h = PRACTICE_GRAPH
    sung = [grid_point(2, x + w * u, y + h - h * (note - 62) / 10)
            for u, note in film.sung_pitch()[film.FLAT_NOTE]]
    return (
        (film.resample(circle), film.resample((icon_point(259, 320), icon_point(259, 377))), INK, -32),
        (film.resample(staff_line), film.resample([icon_point(*p) for p in film.outline('right')]), COLORS[3], -23),
        (film.resample(sung), film.resample([icon_point(*p) for p in film.outline('left')]), PITCH_FEEDBACK, 12),
    )


@cache
def flower_paths():
    x, y = TOOLS_POS[2]
    _, gy, w, h = film.PITCH_PANEL
    trace = [grid_point(3, x + TOOL_SCALE * w * u,
                        y + TOOL_SCALE * (gy + h - h * film.pitch_curve(u)))
             for u in np.linspace(0, 1, 175)]
    _, landscape = film.flower_paths()
    native = (landscape - (film.ICON_LEFT, film.ICON_TOP)) / film.ICON_SCALE
    flower = native * ICON_SCALE + (ICON_X, ICON_Y)
    return np.array(film.resample(trace, len(flower))), flower


def flower_morph(g, t):
    if t < film.FLOWER_LIFT or t >= film.ICON_IN + .46:
        return
    blend_mark = anim(t, film.BOOK_END - .035, film.ICON_IN + .155)
    if blend_mark < 1:
        fly = anim(t, film.FLOWER_LIFT, film.BOOK_END)
        shape = anim(t, film.FLOWER_LIFT + .04, film.BOOK_END - .17)
        tail, flower = flower_paths()
        delta = (flower - tail).mean(axis=0)
        curve = tail + delta * fly + (flower - tail - delta) * shape
        curve[:, 1] += 20 * sin(pi * fly)
        g.line(curve, SAGE, blend(2.8 * GRID_SCALES[3] * TOOL_SCALE, 2.8, shape), 1 - blend_mark)
        g.dot(*curve[-1], 3.1 * GRID_SCALES[3] * TOOL_SCALE, SAGE, 1 - shape)
    if blend_mark:
        with g.move(ICON_X, ICON_Y, ICON_SCALE):
            g.c.set_source_surface(film.mark_surface('flower'), 0, 0)
            g.c.paint_with_alpha(blend_mark)


def brand(g, t):
    accent = anim(t, film.WIDE_CUT[1] - .05, film.GATHER + .13) * (
        1 - anim(t, film.ICON_IN + .15, film.ICON_IN + .40))
    if accent:
        for i, (source, target, color, arc) in enumerate(book_paths()):
            q = anim(t, film.GATHER + .033 * i, film.BOOK_END)
            lift = arc * sin(pi * q)
            stroke = [(blend(x, nx, q), blend(y, ny, q) + lift)
                      for (x, y), (nx, ny) in zip(source, target)]
            width = blend(4.25, 2.9, q) + 1.7 * sin(pi * q)
            g.line(stroke, INK, width, accent * q)
            if q < 1:
                g.line(stroke, color, width, accent * (1 - q))
    flower_morph(g, t)
    reveal = anim(t, film.ICON_IN, film.ICON_IN + .46)
    if reveal:
        with g.move(ICON_X, ICON_Y, ICON_SCALE):
            edge = blend(485., -68., reveal)
            mask = cairo.LinearGradient(0, edge - 58, 0, edge + 73)
            mask.add_color_stop_rgba(0, 1, 1, 1, 0)
            mask.add_color_stop_rgba(1, 1, 1, 1, 1)
            g.c.set_source_surface(film.mark_surface('body' if reveal < 1 else 'whole'), 0, 0)
            g.c.mask(mask)
    title = anim(t, film.ICON_IN + .25, film.ICON_IN + .66)
    if title:
        with g.opacity(title):
            g.text(MID, 677 + 6 * (1 - title), cfg.PRODUCT_NAME, 78, INK, 'serifbold', 'center', 5.1)
            g.text(MID, 737 + 6 * (1 - title), cfg.PRODUCT_EN, 29, MUTED, 'eng', 'center', 2.25)
    descriptor = anim(t, film.ICON_IN + .53, film.ICON_IN + .96)
    if descriptor:
        with g.opacity(descriptor):
            g.text(MID, 799, cfg.PRODUCT_LINE, 35, INK, 'mi-regular', 'center', 2.)


def closing(g, t):
    pull = anim(t, *film.WIDE_CUT)
    remain = 1 - anim(t, film.GATHER + .18, film.BOOK_END - .08)
    if remain:
        scenes = (lambda: ensemble(g, 2., recap=True),
                  lambda: playback(g, film.PRACTICE_CUT[0], recap=True),
                  lambda: practice(g, film.TOOLS_CUT[0], recap=True),
                  lambda: tools_stage(g, film.WIDE_CUT[0], recap=pull > .7,
                                      pitch_trace=t < film.FLOWER_LIFT))
        arrive = anim(t, film.WIDE_CUT[0] + .08, film.WIDE_CUT[1] - .09)
        for i, (draw, (x, y), (x0, y0), pivot, k) in enumerate(
                zip(scenes, GRID_CENTERS, GRID_STARTS, GRID_PIVOTS, GRID_SCALES)):
            live = i == 3
            alpha = remain if live else remain * arrive
            if alpha:
                with g.move(blend(x0, x, pull), blend(y0, y, pull), blend(1 if live else .48, k, pull)):
                    with g.move(-MID, -pivot), g.opacity(alpha):
                        draw()
    titles = anim(t, film.WIDE_CUT[1] - .08, film.WIDE_CUT[1] + .13) * (
        1 - anim(t, film.GATHER + .09, film.GATHER + .47))
    if titles:
        with g.opacity(titles):
            g.line(((MID, 267), (MID, 1005)), SEAM, 1.35)
            g.line(((47, 634), (673, 634)), SEAM, 1.35)
            for (x, y), title in zip(GRID_CENTERS, film.GRID_TITLES):
                g.text(x, y + 153, title, 33, INK, 'mi-medium', 'center', 1.)
    with g.move(0, -235 * anim(t, *film.LOCKUP_SHIFT)):
        brand(g, t)
    qr = anim(t, *film.QR_IN)
    if qr:
        with g.opacity(qr), g.move(MID, 414 + 14 * (1 - qr)):
            film.homepage_card(g)


def draw_scene(g, t):
    if t < film.INTRO_LENGTH:
        opening(g, t)
        return
    t -= film.INTRO_LENGTH
    if t >= film.WIDE_CUT[0]:
        closing(g, t)
        return
    current = ensemble
    for cut, following in ((film.PLAY_CUT, playback), (film.PRACTICE_CUT, practice),
                           (film.TOOLS_CUT, tools_stage)):
        if t < cut[0]:
            break
        if t < cut[1]:
            progress = anim(t, *cut)
            step = W + 84
            with g.move(-step * progress, 16 * sin(pi * progress)):
                current(g, t)
                with g.move(step, 0):
                    following(g, t)
            return
        current = following
    current(g, t)


def frame(t, width=1080, height=1920):
    canvas = cairo.ImageSurface(cairo.FORMAT_RGB24, width, height)
    context = cairo.Context(canvas)
    context.set_source_surface(film.paper_surface(width, height))
    context.paint()
    context.set_antialias(cairo.ANTIALIAS_BEST)
    context.scale(width / W, height / H)
    draw_scene(Brush(context), t)
    canvas.flush()
    return Image.frombuffer('RGB', (width, height), canvas.get_data(),
                            'raw', 'BGRX', canvas.get_stride(), 1)


if __name__ == '__main__':
    film.main(frame, cfg.PORTRAIT_SIZE)
