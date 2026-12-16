import type { model, rendering } from '@coderline/alphatab';

export type SolfegeFormat = 'number' | 'lowercase' | 'syllables';

interface Spelling {
  degree: number;
  accidentalOffset: number;
}

const DEGREE_SEMITONES = [0, 2, 4, 5, 7, 9, 11] as const;
const SHARP_KEY_SIGNATURE_ORDER = [3, 0, 4, 1, 5, 2, 6] as const;
const FLAT_KEY_SIGNATURE_ORDER = [6, 2, 5, 1, 4, 0, 3] as const;
const MAJOR_TONIC_DEGREES = [0, 4, 1, 5, 2, 6, 3, 0, 4, 1, 5, 2, 6, 3, 0] as const;
const SOLFEGE_SYLLABLES = ['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Ti'];
const RAISED_SYLLABLES = ['Di', 'Ri', null, 'Fi', 'Si', 'Li', null];
const LOWERED_SYLLABLES = [null, 'Ra', 'Me', null, 'Se', 'Le', 'Te'];

const SHARP_PREFERRED_SPELLINGS: readonly Spelling[] = [
  { degree: 0, accidentalOffset: 0 },
  { degree: 0, accidentalOffset: 1 },
  { degree: 1, accidentalOffset: 0 },
  { degree: 1, accidentalOffset: 1 },
  { degree: 2, accidentalOffset: 0 },
  { degree: 3, accidentalOffset: 0 },
  { degree: 3, accidentalOffset: 1 },
  { degree: 4, accidentalOffset: 0 },
  { degree: 4, accidentalOffset: 1 },
  { degree: 5, accidentalOffset: 0 },
  { degree: 5, accidentalOffset: 1 },
  { degree: 6, accidentalOffset: 0 },
];

const FLAT_PREFERRED_SPELLINGS: readonly Spelling[] = [
  { degree: 0, accidentalOffset: 0 },
  { degree: 1, accidentalOffset: -1 },
  { degree: 1, accidentalOffset: 0 },
  { degree: 2, accidentalOffset: -1 },
  { degree: 2, accidentalOffset: 0 },
  { degree: 3, accidentalOffset: 0 },
  { degree: 4, accidentalOffset: -1 },
  { degree: 4, accidentalOffset: 0 },
  { degree: 5, accidentalOffset: -1 },
  { degree: 5, accidentalOffset: 0 },
  { degree: 6, accidentalOffset: -1 },
  { degree: 6, accidentalOffset: 0 },
];

const SPELLING_CANDIDATES: readonly (readonly Spelling[])[] = Array.from(
  { length: 12 },
  (_, chroma) => {
    const candidates: Spelling[] = [];
    for (let degree = 0; degree < DEGREE_SEMITONES.length; degree += 1) {
      for (let accidentalOffset = -2; accidentalOffset <= 2; accidentalOffset += 1) {
        const candidateChroma =
          ((DEGREE_SEMITONES[degree] + accidentalOffset) % 12 + 12) % 12;
        if (candidateChroma === chroma) {
          candidates.push({ degree, accidentalOffset });
        }
      }
    }
    return candidates;
  },
);

const keySignatureAccidentalOffset = (keySignature: number, degree: number): number => {
  const order = keySignature >= 0 ? SHARP_KEY_SIGNATURE_ORDER : FLAT_KEY_SIGNATURE_ORDER;
  const affectedCount = Math.min(7, Math.abs(keySignature));
  for (let index = 0; index < affectedCount; index += 1) {
    if (order[index] === degree) return keySignature >= 0 ? 1 : -1;
  }
  return 0;
};

const forcedAccidentalOffset = (accidentalMode: number): number | null => {
  switch (accidentalMode) {
    case 1: // ForceNone
    case 2: // ForceNatural
      return 0;
    case 3: // ForceSharp
      return 1;
    case 4: // ForceDoubleSharp
      return 2;
    case 5: // ForceFlat
      return -1;
    case 6: // ForceDoubleFlat
      return -2;
    default:
      return null;
  }
};

const resolveSpelling = (
  noteValue: number,
  keySignature: number,
  accidentalMode: number,
): Spelling => {
  const chroma = ((noteValue % 12) + 12) % 12;
  const candidates = SPELLING_CANDIDATES[chroma];
  const forcedOffset = forcedAccidentalOffset(accidentalMode);
  if (forcedOffset !== null) {
    const forced = candidates.find(({ accidentalOffset }) => accidentalOffset === forcedOffset);
    if (forced) return forced;
  }

  const signatureMatch = candidates.find(
    ({ degree, accidentalOffset }) =>
      keySignatureAccidentalOffset(keySignature, degree) === accidentalOffset,
  );
  if (signatureMatch) return signatureMatch;
  return (keySignature < 0 ? FLAT_PREFERRED_SPELLINGS : SHARP_PREFERRED_SPELLINGS)[chroma];
};

const accidentalPrefix = (offset: number): string => {
  if (offset < 0) return "♭".repeat(Math.min(2, Math.abs(offset)));
  if (offset > 0) return "♯".repeat(Math.min(2, offset));
  return "";
};

/**
 * Returns a movable-do scale degree for alphaTab's written note value.
 * Degree 1 follows the major tonic implied by the current key signature;
 * minor-key scores therefore use the conventional la-based 6 as tonic.
 */
export function solfegeDegreeParts(
  noteValue: number,
  keySignature: number,
  accidentalMode: number,
  format: SolfegeFormat,
): { symbol: string; prefix: string; altered: boolean } {
  const safeKeySignature = Math.max(-7, Math.min(7, Math.round(keySignature)));
  const spelling = resolveSpelling(noteValue, safeKeySignature, accidentalMode);
  const tonicDegree = MAJOR_TONIC_DEGREES[safeKeySignature + 7];
  const degree = (spelling.degree - tonicDegree + 7) % 7;
  const chromaticOffset =
    spelling.accidentalOffset - keySignatureAccidentalOffset(safeKeySignature, spelling.degree);
  const altered = chromaticOffset !== 0;
  const prefix = accidentalPrefix(chromaticOffset);
  if (format === 'number') return { symbol: String(degree + 1), prefix, altered };

  const chromaticSyllable = chromaticOffset === 1 ? RAISED_SYLLABLES[degree] : chromaticOffset === -1 ? LOWERED_SYLLABLES[degree] : null;
  const syllable = chromaticSyllable ?? SOLFEGE_SYLLABLES[degree];
  const symbol = format === 'lowercase' ? (altered ? syllable : syllable[0]).toLowerCase() : syllable;
  // Preserve uncommon written alterations for which the usual chromatic syllables have no spelling.
  return { symbol, prefix: chromaticSyllable ? '' : prefix, altered };
}

export function solfegeDegreeLabel(noteValue: number, keySignature: number, accidentalMode: number, format: SolfegeFormat = 'number') {
  const { prefix, symbol } = solfegeDegreeParts(noteValue, keySignature, accidentalMode, format);
  return `${prefix}${symbol}`;
}

export function solfegeKeySignature({ beat }: model.Note) {
  return beat.voice.bar.getKeySignatureAt(beat.displayStart);
}

/** Compare adjacent onsets in one part. A qualifying pitch selects its whole chord. */
export function focusedSolfegeBeats(track: model.Track): Set<model.Beat> {
  const focused = new Set<model.Beat>();
  for (const staff of track.staves) {
    let section = 0;
    let key: model.KeySignature | undefined;
    let mode: model.KeySignatureType | undefined;
    const voiceSections = new Map<number, number>();
    for (const bar of staff.bars) {
      const starts = new Set([0]);
      for (const change of bar.notationChanges ?? []) {
        if (change.keySignature !== null || change.keySignatureType !== null) starts.add(change.displayStart);
      }
      const changes = [...starts].map(start => {
        const signature = bar.getKeySignatureAt(start);
        const type = bar.getKeySignatureTypeAt(start);
        if (signature !== key || type !== mode) section++;
        key = signature;
        mode = type;
        return { start, section };
      });
      for (const voice of bar.voices) for (const beat of voice.beats) {
        if (!beat.notes.some(isSolfegeOnset)) continue;
        const onsetSection = (changes.findLast(change => change.start <= beat.displayStart) ?? changes[0]).section;
        if (voiceSections.get(voice.index) === onsetSection) continue;
        focused.add(beat);
        voiceSections.set(voice.index, onsetSection);
      }
    }
  }

  let previous: number[] = [];
  for (const { index } of track.score.masterBars) {
    const onsets = new Map<number, model.Note[]>();
    for (const staff of track.staves) for (const voice of staff.bars[index]?.voices ?? []) for (const beat of voice.beats) {
      const notes = beat.notes.filter(isSolfegeOnset);
      if (!notes.length) continue;
      const tick = Math.round(beat.displayStart * 1e6);
      const group = onsets.get(tick);
      if (group) group.push(...notes);
      else onsets.set(tick, notes);
    }

    // Accidentals carry within a measure on the same staff and written octave.
    const accidentals = new Map<string, { key: number; offset: number }>();
    for (const [, group] of [...onsets].sort(([a], [b]) => a - b)) {
      const current = group.map(note => {
        const key = solfegeKeySignature(note);
        const { degree, accidentalOffset } = resolveSpelling(note.displayValue, key, note.accidentalMode);
        const octave = Math.floor((note.displayValue - accidentalOffset) / 12);
        const pitch = octave * 7 + degree;
        const offset = accidentalOffset - keySignatureAccidentalOffset(key, degree);
        const position = `${note.beat.voice.bar.staff.index}:${pitch}`;
        const earlier = accidentals.get(position);
        // A fifth spans four diatonic steps. Only sixths and larger count, in either direction.
        if (offset || (earlier?.key === key && earlier.offset) || previous.some(from => Math.abs(from - pitch) > 4)) {
          focused.add(note.beat);
        }
        return { pitch, position, key, offset };
      });
      for (const { position, key, offset } of current) accidentals.set(position, { key, offset });
      previous = current.map(({ pitch }) => pitch);
    }
  }
  return focused;
}

function isSolfegeOnset(note: model.Note) {
  return note.isVisible && !note.isPercussion && !note.isDead && !note.isTieDestination;
}

export function createSolfegeOverlay(document: Document, heads: Iterable<rendering.NoteBounds>, scale: number, format: SolfegeFormat = 'number') {
  return buildSolfegeOverlay(document, heads, scale, format).element;
}

export function createPlayerSolfegeOverlay(root: HTMLElement, heads: Iterable<rendering.NoteBounds>, scale: number, format: SolfegeFormat = 'number') {
  return buildSolfegeOverlay(root.ownerDocument, heads, scale, format, root);
}

function buildSolfegeOverlay(document: Document, heads: Iterable<rendering.NoteBounds>, scale: number, format: SolfegeFormat, root?: HTMLElement) {
  const overlay = document.createElement('div');
  overlay.className = 'solfege-overlay';
  overlay.setAttribute('aria-hidden', 'true');
  const baseSize = Math.max(5, 11.25 * scale);
  overlay.style.setProperty('--solfege-base-size', `${baseSize}px`);
  const seen = new Set<string>();
  const gap = 2 * scale / .8;
  const polyphonicBeats = new Map<number, { head: rendering.NoteBounds['noteHeadBounds']; place: (headX: number) => void }[]>();
  for (const { note, noteHeadBounds: head, beatBounds } of heads) {
    if (!note.isVisible || note.isPercussion || note.isDead) continue;
    const degree = solfegeDegreeLabel(note.displayValue, solfegeKeySignature(note), note.accidentalMode, format);
    const polyphonic = root && note.beat.voice.bar.voices.length > 1;
    const key = `${Math.round(head.x * 2)}:${Math.round(head.y * 2)}:${degree}:${polyphonic ? note.beat.id : ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const label = document.createElement('span');
    label.className = 'solfege-degree-label';
    label.textContent = degree;
    const beat = beatBounds.realBounds;
    const place = (headX: number) => {
      const left = headX + head.w + gap;
      const availableWidth = beat.x + beat.w - left - gap;
      const maxSize = Math.max(baseSize, availableWidth / (.65 * degree.length));
      label.style.setProperty('--solfege-max-size', `${maxSize}px`);
      label.style.left = `${left}px`;
    };
    place(head.x);
    label.style.top = `${head.y - gap}px`;
    // Keep the lower-left corner fixed when the font size changes.
    if (root) label.style.transform = 'translateY(-100%)';
    overlay.append(label);
    if (polyphonic) {
      const entries = polyphonicBeats.get(note.beat.id) ?? [];
      entries.push({ head, place });
      polyphonicBeats.set(note.beat.id, entries);
    }
  }

  const aligned = new WeakSet<SVGSVGElement>();
  function alignRenderedHeads() {
    if (!root || !polyphonicBeats.size) return;
    const origin = root.getBoundingClientRect();
    const zoom = origin.width / parseFloat(getComputedStyle(root).width);
    if (!Number.isFinite(zoom) || zoom <= 0) return;
    // AlphaTab's note bounds omit the horizontal displacement between voices.
    // Read the painted positions as SVG systems are mounted.
    for (const svg of root.querySelectorAll<SVGSVGElement>('svg.at-surface-svg')) {
      if (aligned.has(svg)) continue;
      const rect = svg.getBoundingClientRect();
      const left = (rect.left - origin.left) / zoom, top = (rect.top - origin.top) / zoom;
      for (const group of svg.querySelectorAll<SVGGElement>('g[class^="b"]')) {
        const id = /^b(\d+)(?:\s|$)/.exec(group.getAttribute('class') ?? '');
        const entries = id && polyphonicBeats.get(Number(id[1]));
        if (!entries) continue;
        const glyphs = [...group.querySelectorAll<SVGGElement>(':scope > g.at')].flatMap(glyph =>
          /^[\uE0A0-\uE0FF]$/u.test(glyph.textContent ?? '') && glyph.transform.baseVal.numberOfItems === 1
            ? [glyph.transform.baseVal.getItem(0).matrix] : []);
        for (const { head, place } of entries) {
          const centerY = head.y + head.h / 2;
          const match = glyphs.filter(({ f }) => Math.abs(top + f - centerY) < 1)
            .sort((a, b) => Math.abs(left + a.e - head.x) - Math.abs(left + b.e - head.x))[0];
          if (match) place(left + match.e);
        }
      }
      aligned.add(svg);
    }
  }
  return { element: overlay, alignRenderedHeads };
}
