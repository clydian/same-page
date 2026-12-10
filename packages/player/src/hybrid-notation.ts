import { model, type rendering } from '@coderline/alphatab';
import { solfegeDegreeLabel, solfegeDegreeParts, solfegeKeySignature, type SolfegeFormat } from './solfege-degree.ts';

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

export const notationSurface = 'svg.at-surface-svg';

export function clearHybridNotation(svg: SVGSVGElement) {
  svg.querySelectorAll('.hybrid-native-head').forEach(glyph => glyph.classList.remove('hybrid-native-head'));
  svg.querySelectorAll('.hybrid-number, .solfege-fallback').forEach(mark => mark.remove());
}

export function renderHybridNotation(root: HTMLElement, svg: SVGSVGElement, beats: ReadonlyMap<number, rendering.BeatBounds[]>, scale: number, format: SolfegeFormat) {
  const origin = root.getBoundingClientRect();
  const zoom = origin.width / parseFloat(getComputedStyle(root).width);
  if (!Number.isFinite(zoom) || zoom <= 0) return;
  const rect = svg.getBoundingClientRect();
  const left = (rect.left - origin.left) / zoom, top = (rect.top - origin.top) / zoom;
  for (const group of svg.querySelectorAll<SVGGElement>('g[class^="b"]')) {
    const id = /^b(\d+)(?:\s|$)/.exec(group.getAttribute('class') ?? '');
    const bounds = id && beats.get(Number(id[1]));
    if (!bounds) continue;
    const glyphs: NativeGlyph[] = [];
    for (const glyph of group.querySelectorAll<SVGGElement>(':scope > g.at')) {
      if (!/^[\uE0A0-\uE0FF]$/u.test(glyph.textContent ?? '') || glyph.transform.baseVal.numberOfItems !== 1) continue;
      const { e, f } = glyph.transform.baseVal.getItem(0).matrix;
      glyphs.push({ glyph, x: left + e, y: top + f });
    }
    for (const beat of bounds) {
      const used = new Set<NativeGlyph>();
      const notes = (beat.notes ?? []).filter(({ note }) => note.isVisible && !note.isPercussion && !note.isDead)
        .map(({ note, noteHeadBounds: head }) => {
          // The beat group owns its heads. A second voice can shift a head
          // horizontally without shifting its note bounds.
          const native = glyphs.filter(glyph => !used.has(glyph) && Math.abs(glyph.y - head.y - head.h / 2) < 1)
            .sort((a, b) => Math.abs(a.x - head.x) - Math.abs(b.x - head.x))[0];
          if (native) used.add(native);
          return { note, head, native };
        });
      if (notes.length && !replaceHeads(root.ownerDocument, beat, notes, 12.25 * scale, format)) {
        for (const { note, head, native } of notes) {
          // A shared beat ID can occur on multiple notation surfaces. Use
          // this group's own staff bounds when no matching glyph exists.
          if (!native && (head.y < top || head.y >= top + rect.height / zoom)) continue;
          const gap = 2 * scale / .8;
          const label = root.ownerDocument.createElementNS(svgNamespace, 'text');
          label.classList.add('solfege-degree-label', 'solfege-fallback');
          label.setAttribute('aria-hidden', 'true');
          label.setAttribute('x', String((native?.x ?? head.x) - left + head.w + gap));
          label.setAttribute('y', String(head.y - top - gap));
          label.style.setProperty('--solfege-base-size', `${Math.max(5, 11.25 * scale)}px`);
          label.textContent = solfegeDegreeLabel(note.displayValue, solfegeKeySignature(note), note.accidentalMode, format);
          group.append(label);
        }
      }
    }
  }
}

type MatchedNote = { note: model.Note; head: rendering.NoteBounds['noteHeadBounds']; native?: NativeGlyph };

function replaceHeads(document: Document, bounds: rendering.BeatBounds, matched: MatchedNote[], size: number, format: SolfegeFormat) {
  const { beat } = bounds;
  const dashes = beat.duration === model.Duration.Whole ? 3 : beat.duration === model.Duration.Half ? 1 : 0;
  if (beat.graceType !== model.GraceType.None || (dashes && beat.dots)) return false;

  const notes: SolfegeHead[] = [];
  for (const { note, head, native } of matched) {
    if (!native || note.isSmall || !standardHeads.has(native.glyph.textContent ?? '') || native.glyph.classList.contains('hybrid-native-head')) return false;
    const center = native.glyph.firstElementChild?.getAttribute('text-anchor') === 'middle' ? 0 : head.w / 2;
    const { symbol } = solfegeDegreeParts(note.displayValue, solfegeKeySignature(note), note.accidentalMode, format);
    notes.push({ ...native, center, symbol });
  }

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
  if (maxSize < size) return false;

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
  return true;
}
