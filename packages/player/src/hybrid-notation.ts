import { model, type rendering } from '@coderline/alphatab';
import { solfegeDegreeLabel } from './solfege-degree.ts';

const svgNamespace = 'http://www.w3.org/2000/svg';
// Bravura's standard whole, half and black noteheads. Leave special heads alone.
const standardHeads = new Set(['\uE0A2', '\uE0A3', '\uE0A4']);
type NativeHead = { glyph: SVGGElement; x: number; y: number };
type NumberHead = NativeHead & { center: number; degree: string };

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
  const glyphs = new Map<number, NativeHead[]>();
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
  const beats = new Set<rendering.BeatBounds>();
  for (const { beatBounds } of heads()) if (glyphs.has(beatBounds.beat.id)) beats.add(beatBounds);
  for (const bounds of beats) renderBeat(root.ownerDocument, bounds, glyphs.get(bounds.beat.id)!, 12.25 * scale);
}

function renderBeat(document: Document, bounds: rendering.BeatBounds, glyphs: NativeHead[], size: number) {
  const { beat } = bounds;
  const dashes = beat.duration === model.Duration.Whole ? 3 : beat.duration === model.Duration.Half ? 1 : 0;
  if (beat.graceType !== model.GraceType.None || (dashes && beat.dots)) return;

  const notes: NumberHead[] = [];
  const used = new Set<SVGGElement>();
  for (const { note, noteHeadBounds: head } of bounds.notes ?? []) {
    if (!note.isVisible) continue;
    if (note.isPercussion || note.isSmall) return;
    const degree = solfegeDegreeLabel(note.displayValue, beat.voice.bar.keySignature, note.accidentalMode);
    if (degree.length !== 1) return;
    // Seconds and unisons can sit on opposite sides of the stem.
    const match = glyphs.find(({ glyph, x, y }) => !used.has(glyph) && !glyph.classList.contains('hybrid-native-head')
      && Math.abs(x - head.x) < 1 && Math.abs(y - head.y - head.h / 2) < 1);
    if (!match) return;
    const center = match.glyph.firstElementChild?.getAttribute('text-anchor') === 'middle' ? 0 : head.w / 2;
    used.add(match.glyph);
    notes.push({ ...match, center, degree });
  }
  if (!notes.length) return;

  // Keep the whole beat in staff notation when any head cannot be replaced
  // or a shared duration cue would run into the next beat.
  const right = bounds.realBounds.x + bounds.realBounds.w;
  const chordRight = Math.max(...notes.map(note => note.x + note.center));
  const spacing = (right - chordRight) / (dashes + 1);
  let maxSize = dashes ? spacing / .75 : Infinity;
  for (const [index, first] of notes.entries()) {
    for (const second of notes.slice(index + 1)) {
      const horizontal = Math.abs(first.x + first.center - second.x - second.center);
      const vertical = Math.abs(first.y - second.y);
      // Use the width or height of a digit, whichever separates this pair.
      maxSize = Math.min(maxSize, Math.max(horizontal / .7, vertical / .72));
    }
  }
  if (maxSize < size) return;

  const top = notes.reduce((first, second) => first.y <= second.y ? first : second);
  for (const note of notes) {
    const number = document.createElementNS(svgNamespace, 'g');
    number.classList.add('hybrid-number');
    number.setAttribute('transform', note.glyph.getAttribute('transform')!);
    number.style.setProperty('--hybrid-base-size', `${size}px`);
    if (Number.isFinite(maxSize)) number.style.setProperty('--hybrid-max-size', `${maxSize}px`);
    const text = document.createElementNS(svgNamespace, 'text');
    text.setAttribute('x', String(note.center));
    text.setAttribute('dy', '.36em');
    text.textContent = note.degree;
    number.append(text);
    for (let dash = 1; note === top && dash <= dashes; dash++) {
      const line = document.createElementNS(svgNamespace, 'rect');
      const width = size * .48;
      line.setAttribute('x', String(chordRight - note.x + dash * spacing - width / 2));
      line.setAttribute('y', String(-size * .06));
      line.setAttribute('width', String(width));
      line.setAttribute('height', String(size * .12));
      number.append(line);
    }
    note.glyph.classList.add('hybrid-native-head');
    note.glyph.after(number);
  }
}
