import { model, type rendering } from '@coderline/alphatab';
import { solfegeDegreeParts, solfegeKeySignature, type SolfegeFormat } from './solfege-degree.ts';

const svgNamespace = 'http://www.w3.org/2000/svg';
// Bravura's standard whole, half and black noteheads. Leave special heads alone.
const standardHeads = new Set(['\uE0A2', '\uE0A3', '\uE0A4']);
type NativeGlyph = { glyph: SVGGElement; x: number; y: number };
type SolfegeHead = NativeGlyph & { center: number; symbol: string };

function halfWidth(symbol: string) {
  return [...symbol].reduce((width, letter) => {
    if ('DMm'.includes(letter)) return width + .45;
    if (symbol.length > 1 && 'il'.includes(letter)) return width + .15;
    return width + .35;
  }, 0);
}

export function clearHybridNotation(root: HTMLElement) {
  root.querySelectorAll('.hybrid-native-head').forEach(glyph => glyph.classList.remove('hybrid-native-head'));
  root.querySelectorAll('.hybrid-number').forEach(mark => mark.remove());
  root.querySelectorAll('[data-hybrid-rendered]').forEach(svg => svg.removeAttribute('data-hybrid-rendered'));
}

export function renderHybridNotation(root: HTMLElement, heads: Iterable<rendering.NoteBounds>, scale: number, format: SolfegeFormat) {
  const surfaces = root.querySelectorAll<SVGSVGElement>('svg.at-surface-svg:not([data-hybrid-rendered])');
  if (!surfaces.length || !root.offsetWidth) return;
  const origin = root.getBoundingClientRect(), zoom = origin.width / root.offsetWidth;
  if (!zoom) return;

  // Select only native noteheads. Accidentals and other glyphs stay in the original engraving.
  const glyphs = new Map<number, NativeGlyph[]>();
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
      glyphs.set(Number(id[1]), candidates);
    }
    svg.setAttribute('data-hybrid-rendered', '');
  }

  if (!glyphs.size) return;
  const beats = new Set<rendering.BeatBounds>();
  for (const { beatBounds } of heads) {
    if (glyphs.has(beatBounds.beat.id)) beats.add(beatBounds);
  }
  for (const bounds of beats) {
    renderBeat(root.ownerDocument, bounds, glyphs.get(bounds.beat.id)!, 12.25 * scale, format);
  }
}

function renderBeat(document: Document, bounds: rendering.BeatBounds, glyphs: NativeGlyph[], size: number, format: SolfegeFormat) {
  const { beat } = bounds;
  const dashes = beat.duration === model.Duration.Whole ? 3 : beat.duration === model.Duration.Half ? 1 : 0;
  if (beat.graceType !== model.GraceType.None || (dashes && beat.dots)) return;

  const notes: SolfegeHead[] = [];
  const used = new Set<SVGGElement>();
  for (const { note, noteHeadBounds: head } of bounds.notes ?? []) {
    if (!note.isVisible) continue;
    if (note.isPercussion || note.isSmall) return;
    // Seconds and unisons can sit on opposite sides of the stem.
    const match = glyphs.find(({ glyph, x, y }) => !used.has(glyph) && !glyph.classList.contains('hybrid-native-head')
      && Math.abs(x - head.x) < 1 && Math.abs(y - head.y - head.h / 2) < 1);
    if (!match) return;
    const center = match.glyph.firstElementChild?.getAttribute('text-anchor') === 'middle' ? 0 : head.w / 2;
    const { symbol } = solfegeDegreeParts(note.displayValue, solfegeKeySignature(note), note.accidentalMode, format);
    used.add(match.glyph);
    notes.push({ ...match, center, symbol });
  }
  if (!notes.length) return;

  let maxSize = Infinity;
  notes.sort((first, second) => first.x + first.center - second.x - second.center);
  for (const [index, first] of notes.entries()) {
    for (const second of notes.slice(index + 1)) {
      const gap = second.x + second.center - first.x - first.center;
      const vertical = Math.abs(first.y - second.y);
      const width = halfWidth(first.symbol) + halfWidth(second.symbol);
      const needed = size * width;
      // Follow the engraving's stagger for adjacent heads. Letter syllables can
      // extend to the right while the left head stays clear of its accidental.
      if (second.x - first.x > 1 && vertical < size * .72 && gap < needed
        && (first.symbol.length > 1 || second.symbol.length > 1)) {
        second.center += needed - gap;
        maxSize = Math.min(maxSize, size);
      } else {
        maxSize = Math.min(maxSize, Math.max(gap / width, vertical / .72));
      }
    }
  }

  const right = bounds.realBounds.x + bounds.realBounds.w;
  const chordRight = Math.max(...notes.map(note => note.x + note.center));
  const spacing = (right - chordRight) / (dashes + 1);
  if (dashes) maxSize = Math.min(maxSize, spacing / .75);
  for (const note of notes) {
    const center = note.x + note.center;
    const available = (dashes ? chordRight + spacing : right) - center;
    maxSize = Math.min(maxSize, available / (halfWidth(note.symbol) + (dashes ? .25 : 0)));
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
    text.textContent = note.symbol;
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
