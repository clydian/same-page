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

  const usualSyllable = SOLFEGE_SYLLABLES[degree];
  if (!altered) return { symbol: format === 'lowercase' ? usualSyllable[0].toLowerCase() : usualSyllable, prefix, altered };
  const chromaticSyllable = chromaticOffset === 1 ? RAISED_SYLLABLES[degree] : chromaticOffset === -1 ? LOWERED_SYLLABLES[degree] : null;
  // Preserve uncommon written alterations for which the usual chromatic syllables have no spelling.
  return chromaticSyllable ? { symbol: chromaticSyllable, prefix: '', altered } : { symbol: usualSyllable, prefix, altered };
}

export function solfegeDegreeLabel(noteValue: number, keySignature: number, accidentalMode: number, format: SolfegeFormat = 'number') {
  const { prefix, symbol } = solfegeDegreeParts(noteValue, keySignature, accidentalMode, format);
  return `${prefix}${symbol}`;
}

export function solfegeKeySignature({ beat }: model.Note) {
  return beat.voice.bar.getKeySignatureAt(beat.displayStart);
}

/** Collect adjacent groups within one MusicXML part, including simultaneous divisi in separate XML voices. */
export function focusedSolfegeNotes(track: model.Track): Set<model.Note> {
  const focused = new Set<model.Note>();
  let previous: number[] = [];
  for (const { index } of track.score.masterBars) {
    const onsets = new Map<number, model.Note[]>();
    for (const staff of track.staves) for (const voice of staff.bars[index]?.voices ?? []) for (const beat of voice.beats) {
      const notes = beat.notes.filter(note => note.isVisible && !note.isPercussion && !note.isDead && !note.isTieDestination);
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
          focused.add(note);
        }
        return { pitch, position, key, offset };
      });
      for (const { position, key, offset } of current) accidentals.set(position, { key, offset });
      previous = current.map(({ pitch }) => pitch);
    }
  }
  return focused;
}

export function createSolfegeOverlay(document: Document, heads: Iterable<rendering.NoteBounds>, scale: number, format: SolfegeFormat = 'number') {
  const overlay = document.createElement('div');
  overlay.className = 'solfege-overlay';
  overlay.setAttribute('aria-hidden', 'true');
  const baseSize = Math.max(5, 11.25 * scale);
  overlay.style.setProperty('--solfege-base-size', `${baseSize}px`);
  const seen = new Set<string>();
  const gap = 2 * scale / .8;
  for (const { note, noteHeadBounds: head, beatBounds } of heads) {
    if (!note.isVisible || note.isPercussion || note.isDead) continue;
    const degree = solfegeDegreeLabel(note.displayValue, solfegeKeySignature(note), note.accidentalMode, format);
    const key = `${Math.round(head.x * 2)}:${Math.round(head.y * 2)}:${degree}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const label = document.createElement('span');
    label.className = 'solfege-degree-label';
    label.textContent = degree;
    const left = head.x + head.w + gap;
    const beat = beatBounds.realBounds;
    // Constrain enlargement to the current beat when the next glyph is close.
    const availableWidth = beat.x + beat.w - left - gap;
    const maxSize = Math.max(baseSize, availableWidth / (.65 * degree.length));
    label.style.setProperty('--solfege-max-size', `${maxSize}px`);
    label.style.left = `${left}px`;
    label.style.top = `${head.y - gap}px`;
    overlay.append(label);
  }
  return overlay;
}
