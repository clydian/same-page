import { model, type rendering } from '@coderline/alphatab';
import { solfegeDegreeLabel } from './solfege-degree.ts';

const svgNamespace = 'http://www.w3.org/2000/svg';
// Bravura's standard whole, half and black noteheads. Leave special heads alone.
const standardHeads = new Set(['\uE0A2', '\uE0A3', '\uE0A4']);
const standardAccidentals = new Set(['\uE260', '\uE261', '\uE262']);
const accidentalGlyph = /^[\uE260-\uE27F]$/u;
const digitHalfWidth = .35;
const prefixWidth = .9;
type NativeGlyph = { glyph: SVGGElement; x: number; y: number };
type NativeBeat = { heads: NativeGlyph[]; accidentals: NativeGlyph[] };
type NumberHead = NativeGlyph & { center: number; digit: string; prefix: string; accidental?: NativeGlyph };

export function clearHybridNotation(root: HTMLElement) {
  root.querySelectorAll('.hybrid-native-head, .hybrid-native-accidental').forEach(glyph => {
    glyph.classList.remove('hybrid-native-head', 'hybrid-native-accidental');
  });
  root.querySelectorAll('.hybrid-number').forEach(number => number.remove());
  root.querySelectorAll('[data-hybrid-rendered]').forEach(svg => svg.removeAttribute('data-hybrid-rendered'));
}

export function renderHybridNotation(root: HTMLElement, heads: () => Iterable<rendering.NoteBounds>, scale: number) {
  const surfaces = root.querySelectorAll<SVGSVGElement>('svg.at-surface-svg:not([data-hybrid-rendered])');
  if (!surfaces.length || !root.offsetWidth) return;
  const origin = root.getBoundingClientRect(), zoom = origin.width / root.offsetWidth;
  if (!zoom) return;

  // Match the native glyph by beat and pitch height before replacing a symbol.
  const glyphs = new Map<number, NativeBeat>();
  for (const svg of surfaces) {
    const rect = svg.getBoundingClientRect();
    for (const group of svg.querySelectorAll<SVGGElement>('g[class^="b"]')) {
      const id = /^b(\d+)(?:\s|$)/.exec(group.getAttribute('class') ?? '');
      if (!id) continue;
      const candidates = glyphs.get(Number(id[1])) ?? { heads: [], accidentals: [] };
      for (const glyph of group.querySelectorAll<SVGGElement>(':scope > g.at')) {
        const symbol = glyph.textContent ?? '';
        const target = standardHeads.has(symbol) ? candidates.heads : accidentalGlyph.test(symbol) ? candidates.accidentals : null;
        if (!target) continue;
        const transform = glyph.transform.baseVal;
        if (transform.numberOfItems !== 1) continue;
        const { e, f } = transform.getItem(0).matrix;
        target.push({ glyph, x: (rect.left - origin.left) / zoom + e, y: (rect.top - origin.top) / zoom + f });
      }
      if (candidates.heads.length) glyphs.set(Number(id[1]), candidates);
    }
    svg.setAttribute('data-hybrid-rendered', '');
  }

  if (!glyphs.size) return;
  const beats = new Set<rendering.BeatBounds>();
  for (const { beatBounds } of heads()) if (glyphs.has(beatBounds.beat.id)) beats.add(beatBounds);
  for (const bounds of beats) renderBeat(root.ownerDocument, bounds, glyphs.get(bounds.beat.id)!, 12.25 * scale);
}

function renderBeat(document: Document, bounds: rendering.BeatBounds, glyphs: NativeBeat, size: number) {
  const { beat } = bounds;
  const dashes = beat.duration === model.Duration.Whole ? 3 : beat.duration === model.Duration.Half ? 1 : 0;
  if (beat.graceType !== model.GraceType.None || (dashes && beat.dots)) return;

  const notes: NumberHead[] = [];
  const used = new Set<SVGGElement>();
  const usedAccidentals = new Set<NativeGlyph>();
  const keySignature = beat.voice.bar.getKeySignatureAt(beat.displayStart);
  for (const { note, noteHeadBounds: head } of bounds.notes ?? []) {
    if (!note.isVisible) continue;
    if (note.isPercussion || note.isSmall) return;
    const degree = solfegeDegreeLabel(note.displayValue, keySignature, note.accidentalMode);
    if (degree.length > 2) return;
    // Seconds and unisons can sit on opposite sides of the stem.
    const match = glyphs.heads.find(({ glyph, x, y }) => !used.has(glyph) && !glyph.classList.contains('hybrid-native-head')
      && Math.abs(x - head.x) < 1 && Math.abs(y - head.y - head.h / 2) < 1);
    if (!match) return;
    const center = match.glyph.firstElementChild?.getAttribute('text-anchor') === 'middle' ? 0 : head.w / 2;
    const accidentals = glyphs.accidentals.filter(accidental => accidental.glyph.parentElement === match.glyph.parentElement
      && accidental.x < match.x && Math.abs(accidental.y - match.y) < 1);
    const [accidental] = accidentals;
    if (accidentals.length > 1 || (accidental && (usedAccidentals.has(accidental)
      || !standardAccidentals.has(accidental.glyph.textContent ?? '')))) return;
    if (accidental) usedAccidentals.add(accidental);
    // A written accidental on an in-key pitch restores the unaltered scale degree.
    const prefix = degree.slice(0, -1) || (accidental ? '♮' : '');
    used.add(match.glyph);
    notes.push({ ...match, center, digit: degree.slice(-1), prefix, accidental });
  }
  if (!notes.length || glyphs.accidentals.some(accidental => !usedAccidentals.has(accidental)
    && notes.some(note => note.glyph.parentElement === accidental.glyph.parentElement))) return;

  // Keep the whole beat in staff notation when any head cannot be replaced
  // or a shared duration cue would run into the next beat.
  const right = bounds.realBounds.x + bounds.realBounds.w;
  const chordRight = Math.max(...notes.map(note => note.x + note.center));
  const spacing = (right - chordRight) / (dashes + 1);
  let maxSize = dashes ? spacing / .75 : Infinity;
  for (const [index, first] of notes.entries()) {
    if (first.prefix) {
      const left = prefixLeftEdge(first, bounds.realBounds.x);
      maxSize = Math.min(maxSize, (first.x + first.center - left) / (digitHalfWidth + prefixWidth));
    }
    for (const second of notes.slice(index + 1)) {
      const deltaX = first.x + first.center - second.x - second.center;
      const vertical = Math.abs(first.y - second.y);
      const rightHead = deltaX >= 0 ? first : second;
      const width = 2 * digitHalfWidth + (rightHead.prefix ? prefixWidth : 0);
      const height = first.prefix && second.prefix ? .95 : .72;
      maxSize = Math.min(maxSize, Math.max(Math.abs(deltaX) / width, vertical / height));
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
    if (note.prefix) {
      const prefix = document.createElementNS(svgNamespace, 'tspan');
      prefix.setAttribute('dx', '-.38em');
      prefix.setAttribute('text-anchor', 'end');
      prefix.textContent = note.prefix;
      const digit = document.createElementNS(svgNamespace, 'tspan');
      digit.setAttribute('x', String(note.center));
      digit.textContent = note.digit;
      text.append(prefix, digit);
      note.accidental?.glyph.classList.add('hybrid-native-accidental');
    } else {
      text.textContent = note.digit;
    }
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

function prefixLeftEdge(note: NumberHead, beatLeft: number) {
  if (note.accidental) return note.accidental.x;
  // An inherited accidental may have no glyph of its own. Use the free
  // space after the preceding beat when this beat has no pre-note glyph.
  const group = note.glyph.parentElement;
  const previous = group?.previousElementSibling;
  if (group?.firstElementChild !== note.glyph || !(previous instanceof SVGGraphicsElement)
    || !/^b\d+(?:\s|$)/.test(previous.getAttribute('class') ?? '')) return beatLeft;
  const { x, width } = previous.getBBox();
  const svgLeft = note.x - note.glyph.transform.baseVal.getItem(0).matrix.e;
  return svgLeft + x + width + 1;
}
