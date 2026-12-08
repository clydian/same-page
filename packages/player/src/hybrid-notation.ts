import { model, type rendering } from '@coderline/alphatab';
import { solfegeDegreeLabel } from './solfege-degree.ts';

const svgNamespace = 'http://www.w3.org/2000/svg';
// Bravura's standard whole, half and black noteheads. Leave special heads alone.
const standardHeads = new Set(['\uE0A2', '\uE0A3', '\uE0A4']);

export function clearHybridNotation(root: HTMLElement) {
  root.querySelectorAll('.hybrid-native-head').forEach(head => head.classList.remove('hybrid-native-head'));
  root.querySelectorAll('.hybrid-number').forEach(number => number.remove());
  root.querySelectorAll('[data-hybrid-rendered]').forEach(svg => svg.removeAttribute('data-hybrid-rendered'));
}

export function renderHybridNotation(root: HTMLElement, heads: () => Iterable<rendering.NoteBounds>, scale: number) {
  const surfaces = root.querySelectorAll<SVGSVGElement>('svg.at-surface-svg:not([data-hybrid-rendered])');
  if (!surfaces.length || !root.offsetWidth) return;
  const origin = root.getBoundingClientRect(), zoom = origin.width / root.offsetWidth;
  if (!zoom) return;

  // Match the native glyph by beat and pitch height before replacing a symbol.
  const glyphs = new Map<number, { glyph: SVGGElement; x: number; y: number }[]>();
  for (const svg of surfaces) {
    const rect = svg.getBoundingClientRect();
    for (const group of svg.querySelectorAll<SVGGElement>('g[class^="b"]')) {
      const id = /^b(\d+)(?:\s|$)/.exec(group.getAttribute('class') ?? '');
      if (!id) continue;
      const candidates = glyphs.get(Number(id[1])) ?? [];
      for (const glyph of group.querySelectorAll<SVGGElement>(':scope > g.at')) {
        if (!standardHeads.has(glyph.textContent ?? '')) continue;
        const transform = glyph.transform.baseVal;
        if (transform.numberOfItems !== 1) continue;
        const { e, f } = transform.getItem(0).matrix;
        candidates.push({ glyph, x: (rect.left - origin.left) / zoom + e, y: (rect.top - origin.top) / zoom + f });
      }
      if (candidates.length) glyphs.set(Number(id[1]), candidates);
    }
    svg.setAttribute('data-hybrid-rendered', '');
  }

  if (!glyphs.size) return;
  const document = root.ownerDocument;
  const size = 12.25 * scale;
  for (const { note, noteHeadBounds: head, beatBounds } of heads()) {
    const beat = note.beat;
    const matches = glyphs.get(beat.id);
    if (!matches || !note.isVisible || note.isPercussion || note.isSmall || beat.graceType !== model.GraceType.None) continue;
    const key = beat.voice.bar.keySignature;
    const degree = solfegeDegreeLabel(note.displayValue, key, note.accidentalMode);
    if (degree.length !== 1) continue;
    const match = matches.find(({ glyph, y }) => !glyph.classList.contains('hybrid-native-head')
      && Math.abs(y - head.y - head.h / 2) < 1);
    if (!match) continue;
    const dashes = beat.duration === model.Duration.Whole ? 3 : beat.duration === model.Duration.Half ? 1 : 0;
    const right = beatBounds.realBounds.x + beatBounds.realBounds.w;
    // AlphaTab can shift one of two unison heads sideways during voicing.
    const x = match.glyph.firstElementChild?.getAttribute('text-anchor') === 'middle' ? 0 : head.w / 2;
    const spacing = (right - match.x - x) / (dashes + 1);
    if (dashes && (beat.dots || beat.notes.length > 1 || spacing < size * .75)) continue;

    const number = document.createElementNS(svgNamespace, 'g');
    number.classList.add('hybrid-number');
    number.setAttribute('transform', match.glyph.getAttribute('transform')!);
    const cue = document.createElementNS(svgNamespace, 'rect');
    cue.classList.add('hybrid-note-cue');
    cue.setAttribute('x', String(x - size * .85));
    cue.setAttribute('y', String(-size * .68));
    cue.setAttribute('width', String(size * 1.7));
    cue.setAttribute('height', String(size * 1.36));
    cue.setAttribute('rx', String(size * .28));
    number.append(cue);
    const text = document.createElementNS(svgNamespace, 'text');
    text.setAttribute('x', String(x));
    text.setAttribute('y', String(size * .36));
    text.setAttribute('font-size', String(size));
    text.textContent = degree;
    number.append(text);
    const octave = Math.floor((note.displayValue - 60 - ((key * 7 % 12) + 12) % 12) / 12);
    for (let dot = 0; dot < Math.abs(octave); dot++) {
      const circle = document.createElementNS(svgNamespace, 'circle');
      circle.setAttribute('cx', String(x));
      circle.setAttribute('cy', String(-Math.sign(octave) * size * (.66 + dot * .33)));
      circle.setAttribute('r', String(size * .1));
      number.append(circle);
    }
    for (let dash = 1; dash <= dashes; dash++) {
      const line = document.createElementNS(svgNamespace, 'rect');
      const width = size * .48;
      line.setAttribute('x', String(x + dash * spacing - width / 2));
      line.setAttribute('y', String(-size * .06));
      line.setAttribute('width', String(width));
      line.setAttribute('height', String(size * .12));
      number.append(line);
    }
    match.glyph.classList.add('hybrid-native-head');
    match.glyph.after(number);
  }
}
