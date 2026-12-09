import { model, type rendering } from '@coderline/alphatab';
import { createSolfegeOverlay, solfegeDegreeParts, solfegeKeySignature, type SolfegeFormat } from './solfege-degree.ts';

const svgNamespace = 'http://www.w3.org/2000/svg';
// Bravura's standard whole, half and black noteheads. Leave special heads alone.
const standardHeads = new Set(['\uE0A2', '\uE0A3', '\uE0A4']);
const standardAccidentals = new Set(['\uE260', '\uE261', '\uE262']);
const accidentalGlyph = /^[\uE260-\uE27F]$/u;
const prefixWidth = .9;
type NativeGlyph = { glyph: SVGGElement; x: number; y: number };
type NativeBeat = { heads: NativeGlyph[]; accidentals: NativeGlyph[] };
type SolfegeHead = NativeGlyph & { center: number; symbol: string; prefix: string; replace: boolean; accidental?: NativeGlyph };

function halfWidth(head: SolfegeHead) {
  if (!head.replace) return .5;
  return [...head.symbol].reduce((width, letter) => {
    if ('DMm'.includes(letter)) return width + .45;
    if (head.symbol.length > 1 && 'il'.includes(letter)) return width + .15;
    return width + .35;
  }, 0);
}

export function clearHybridNotation(root: HTMLElement) {
  root.querySelectorAll('.hybrid-native-head, .hybrid-native-accidental').forEach(glyph => {
    glyph.classList.remove('hybrid-native-head', 'hybrid-native-accidental');
  });
  root.querySelectorAll('.hybrid-number, .hybrid-fallback').forEach(mark => mark.remove());
  root.querySelectorAll('[data-hybrid-rendered]').forEach(svg => svg.removeAttribute('data-hybrid-rendered'));
}

export function renderHybridNotation(root: HTMLElement, heads: () => Iterable<rendering.NoteBounds>, scale: number, format: SolfegeFormat, selected?: (note: model.Note) => boolean) {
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
      glyphs.set(Number(id[1]), candidates);
    }
    svg.setAttribute('data-hybrid-rendered', '');
  }

  if (!glyphs.size) return;
  const beats = new Set<rendering.BeatBounds>();
  for (const { beatBounds, note } of heads()) {
    if (glyphs.has(beatBounds.beat.id) && (!selected || selected(note))) beats.add(beatBounds);
  }
  const fallback: rendering.NoteBounds[] = [];
  for (const bounds of beats) {
    const replaced = renderBeat(root.ownerDocument, bounds, glyphs.get(bounds.beat.id)!, 12.25 * scale, format, selected);
    if (!replaced && (selected || format !== 'number')) {
      fallback.push(...(bounds.notes ?? []).filter(({ note }) => !selected || selected(note)));
    }
  }
  if (fallback.length) {
    const overlay = createSolfegeOverlay(root.ownerDocument, fallback, scale, format);
    overlay.classList.add('hybrid-fallback');
    root.append(overlay);
  }
}

function renderBeat(document: Document, bounds: rendering.BeatBounds, glyphs: NativeBeat, size: number, format: SolfegeFormat, selected?: (note: model.Note) => boolean) {
  const { beat } = bounds;
  const dashes = beat.duration === model.Duration.Whole ? 3 : beat.duration === model.Duration.Half ? 1 : 0;
  if (beat.graceType !== model.GraceType.None || (dashes && beat.dots)) return false;

  const notes: SolfegeHead[] = [];
  const used = new Set<SVGGElement>();
  const usedAccidentals = new Set<NativeGlyph>();
  for (const { note, noteHeadBounds: head } of bounds.notes ?? []) {
    if (!note.isVisible) continue;
    if (note.isPercussion || note.isSmall) return false;
    const replace = !selected || selected(note);
    const { symbol, prefix: writtenPrefix, altered } = solfegeDegreeParts(note.displayValue, solfegeKeySignature(note), note.accidentalMode, format);
    if (replace && writtenPrefix.length > 1) return false;
    // Seconds and unisons can sit on opposite sides of the stem.
    const match = glyphs.heads.find(({ glyph, x, y }) => !used.has(glyph) && !glyph.classList.contains('hybrid-native-head')
      && Math.abs(x - head.x) < 1 && Math.abs(y - head.y - head.h / 2) < 1);
    if (!match) return false;
    const center = match.glyph.firstElementChild?.getAttribute('text-anchor') === 'middle' ? 0 : head.w / 2;
    const accidentals = glyphs.accidentals.filter(accidental => accidental.glyph.parentElement === match.glyph.parentElement
      && accidental.x < match.x && Math.abs(accidental.y - match.y) < 1);
    const [accidental] = accidentals;
    if (accidentals.length > 1 || (accidental && (usedAccidentals.has(accidental)
      || !standardAccidentals.has(accidental.glyph.textContent ?? '')))) return false;
    if (accidental) usedAccidentals.add(accidental);
    // A written accidental on an in-key pitch restores the unaltered scale degree.
    const prefix = writtenPrefix || (accidental && !altered ? '♮' : '');
    used.add(match.glyph);
    notes.push({ ...match, center, symbol, prefix, replace, accidental });
  }
  if (!notes.length || glyphs.accidentals.some(accidental => !usedAccidentals.has(accidental)
    && notes.some(note => note.glyph.parentElement === accidental.glyph.parentElement))) return false;

  // A half or whole chord's duration line is shared. Keep all hollow heads and
  // fall back to labels if only some are selected, so no voice loses its duration cue.
  if (dashes && notes.some(note => !note.replace)) return false;
  const right = bounds.realBounds.x + bounds.realBounds.w;
  const chordRight = Math.max(...notes.map(note => note.x + note.center));
  const spacing = (right - chordRight) / (dashes + 1);
  let maxSize = dashes ? spacing / .75 : Infinity;
  for (const [index, first] of notes.entries()) {
    if (first.replace && first.prefix) {
      const left = prefixLeftEdge(first, bounds.realBounds.x);
      maxSize = Math.min(maxSize, (first.x + first.center - left) / (halfWidth(first) + prefixWidth));
    }
    if (first.replace && first.symbol.length > 1) {
      const center = first.x + first.center;
      const available = dashes ? chordRight + spacing - center : right - center;
      maxSize = Math.min(maxSize, available / (halfWidth(first) + (dashes ? .25 : 0)));
    }
    for (const second of notes.slice(index + 1)) {
      if (!first.replace && !second.replace) continue;
      const deltaX = first.x + first.center - second.x - second.center;
      const vertical = Math.abs(first.y - second.y);
      const rightHead = deltaX >= 0 ? first : second;
      const width = halfWidth(first) + halfWidth(second) + (rightHead.prefix ? prefixWidth : 0);
      const height = first.prefix && second.prefix ? .95 : .72;
      maxSize = Math.min(maxSize, Math.max(Math.abs(deltaX) / width, vertical / height));
    }
  }
  if (maxSize < size) return false;

  const top = notes.reduce((first, second) => first.y <= second.y ? first : second);
  for (const note of notes) {
    if (!note.replace) continue;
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
      prefix.setAttribute('dx', `${-halfWidth(note) - .03}em`);
      prefix.setAttribute('text-anchor', 'end');
      prefix.textContent = note.prefix;
      const symbol = document.createElementNS(svgNamespace, 'tspan');
      symbol.setAttribute('x', String(note.center));
      symbol.textContent = note.symbol;
      text.append(prefix, symbol);
    } else {
      text.textContent = note.symbol;
    }
    note.accidental?.glyph.classList.add('hybrid-native-accidental');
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
  return true;
}

function prefixLeftEdge(note: SolfegeHead, beatLeft: number) {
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
