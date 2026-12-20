import { PitchDetector } from 'pitchy';
import type { SightSingingExtraBadge } from '../../shared/sight-singing-results';
import type { MelodyNote } from './melody';

export type PitchFrame = { time: number; midi: number | null };
// Overlap 43–46 ms windows to sample the middle of short notes at 44.1/48 kHz.
export const pitchWindowSize = 2048;
const fullCreditCents = 15;
const maxMatchedCents = 50;
// Include the same sharp-side tolerance at C8 as at any other target note.
export const sightSingingMaxMidi = 108 + maxMatchedCents / 100;
export const frequency = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
export function formatCents(cents: number) {
  const rounded = Math.sign(cents) * Math.round(Math.abs(cents));
  return rounded > 0 ? `+${rounded}` : String(rounded);
}
export const pitchName = (midi: number) => `${['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'][((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;

export function createPitchReader(sampleRate: number, maxHz = frequency(sightSingingMaxMidi)) {
  const detector = PitchDetector.forFloat32Array(pitchWindowSize);
  detector.minVolumeDecibels = -48;
  return (samples: Float32Array) => {
    const [hz, clarity] = detector.findPitch(samples, sampleRate);
    return clarity >= .87 && hz >= 55 && hz <= maxHz ? 69 + 12 * Math.log2(hz / 440) : null;
  };
}

export function matchTargetPitch(note: MelodyNote, sung: number) {
  const octave = Math.round((sung - note.midi) / 12);
  let best = { midi: note.midi, octave, error: sung - (note.midi + octave * 12) };
  if (note.chord) for (const midi of note.chord) {
    const octave = Math.round((sung - midi) / 12);
    const error = sung - (midi + octave * 12);
    const difference = Math.abs(error) - Math.abs(best.error);
    if (difference < 0 || (difference === 0 && Math.abs(octave) < Math.abs(best.octave))) best = { midi, octave, error };
  }
  return best;
}

function circularPitchMedian(pitches: number[], note: MelodyNote) {
  const target = note.midi;
  let x = 0, y = 0;
  for (const pitch of pitches) {
    const angle = ((pitch - target) % 12) * Math.PI / 6;
    x += Math.cos(angle);
    y += Math.sin(angle);
  }
  // Nearly opposing pitches do not provide a reliable place to cut the circle.
  if (Math.hypot(x, y) < .1 * pitches.length) return null;

  const anchor = target + Math.atan2(y, x) * 6 / Math.PI;
  // Unwrap into the octave centered on the circular mean, then use an ordinary median.
  const unwrapped = pitches.map(pitch => pitch - 12 * Math.floor((pitch - anchor + 6) / 12)).sort((a, b) => a - b);
  const median = (unwrapped[Math.floor((pitches.length - 1) / 2)] + unwrapped[Math.floor(pitches.length / 2)]) / 2;

  // Count every register before deciding whether half the samples support a written octave.
  const octaves = new Map<number, number>();
  for (const pitch of pitches) {
    const octave = Math.round((pitch - median) / 12);
    octaves.set(octave, (octaves.get(octave) ?? 0) + 1);
  }
  const half = pitches.length / 2;
  const writtenAtHalf: { sung: number; midi: number }[] = [];
  for (const [octave, count] of octaves) {
    if (count < half) continue;
    const sung = median + octave * 12;
    if (count > half) return { median, sung };
    const match = matchTargetPitch(note, sung);
    if (match.octave === 0) writtenAtHalf.push({ sung, midi: match.midi });
  }
  writtenAtHalf.sort((a, b) => Math.abs(a.midi - target) - Math.abs(b.midi - target) || a.midi - b.midi);
  return { median, sung: writtenAtHalf[0]?.sung ?? null };
}

// Leave the detector and normal attack/release grace period out of a sustained mismatch.
const sustainedSeconds = .12;
const maxFrameGap = .04;
const noteEdge = (duration: number) => Math.min(.065, duration * .2);

function persistentFrame<T>(frames: PitchFrame[], first: number, end: number, read: (frame: PitchFrame) => T | undefined) {
  let since = 0, previous = -Infinity;
  for (let index = first; index < end; index++) {
    const frame = frames[index];
    const value = read(frame);
    if (value === undefined) { previous = -Infinity; continue; }
    // A rejected frame or a break in sampling starts a new run.
    if (frame.time - previous > maxFrameGap + 1e-9) since = frame.time;
    if (frame.time - since >= sustainedSeconds - 1e-9) return value;
    previous = frame.time;
  }
}

export function assessNotes(notes: MelodyNote[], frames: PitchFrame[], compareLines = false, sampleStep?: number, shift = 0) {
  let cursor = 0;
  return notes.map(note => {
    const edge = noteEdge(note.end - note.start);
    const insideStart = note.start + edge + shift, insideEnd = note.end - edge + shift;
    const pitches: number[] = [];
    while (cursor < frames.length && frames[cursor].time < insideStart) cursor++;
    const first = cursor;
    while (cursor < frames.length && frames[cursor].time < insideEnd) {
      const midi = frames[cursor++].midi;
      if (midi !== null) pitches.push(midi);
    }
    const sampled = cursor - first;
    // A short note's scoring window may fall between pitch analysis frames.
    if (sampled === 0 || sampleStep !== undefined && sampled < Math.max(3, Math.floor(.8 * (insideEnd - insideStart) / sampleStep))) {
      return { note, target: null, octave: null, sung: null, cents: null, status: 'insufficientData' } as const;
    }
    if (pitches.length / sampled < .5) {
      return { note, target: null, octave: null, sung: null, cents: null, status: 'missed' } as const;
    }
    const pitch = circularPitchMedian(pitches, note);
    if (!pitch) {
      return { note, target: null, octave: null, sung: null, cents: null, status: 'wrongNote' } as const;
    }
    // Compare one representative pitch with the chord, not one chord tone per frame.
    const match = matchTargetPitch(note, pitch.sung ?? pitch.median);
    const cents = Math.round(match.error * 1000) / 10;
    const status = Math.abs(cents) > maxMatchedCents ? 'wrongNote'
      : cents > fullCreditCents ? 'sharp' : cents < -fullCreditCents ? 'flat' : 'inTune';
    // With several legal lines, a long note's median can hide a sung detour
    // into a different line. Check its interior against the same pitch options.
    if (compareLines && status !== 'wrongNote') {
      const mismatch = persistentFrame(frames, first, cursor, ({ midi }) => {
        if (midi === null) return { missed: true } as const;
        const observed = matchTargetPitch(note, midi);
        const observedCents = Math.round(observed.error * 1000) / 10;
        return Math.abs(observedCents) > maxMatchedCents ? { missed: false, midi, observed, cents: observedCents } as const : undefined;
      });
      if (mismatch?.missed) return { note, target: null, octave: null, sung: null, cents: null, status: 'missed' } as const;
      if (mismatch) return { note, target: mismatch.observed.midi, octave: mismatch.observed.octave,
        sung: mismatch.midi, cents: mismatch.cents, status: 'wrongNote' } as const;
    }
    return { note, target: match.midi, octave: pitch.sung === null ? null : match.octave, sung: pitch.sung, cents, status } as const;
  });
}

/** Return one aligned detection time per gap, allowing room for note transitions. */
export function sungRests(notes: readonly { start: number; end: number }[], frames: PitchFrame[], start: number, end: number, shift = 0) {
  let cursor = 0;
  const extra: number[] = [];
  const checkGap = (until: number) => {
    const edge = noteEdge(until - start);
    while (cursor < frames.length && frames[cursor].time < start + edge + shift) cursor++;
    const first = cursor;
    while (cursor < frames.length && frames[cursor].time < until - edge + shift) cursor++;
    const detected = persistentFrame(frames, first, cursor, frame => frame.midi === null ? undefined : frame.time);
    if (detected !== undefined) extra.push(detected - shift);
  };
  for (const note of notes) {
    if (note.start > start) checkGap(note.start);
    start = Math.max(start, note.end);
  }
  if (end > start) checkGap(end);
  return extra;
}

export function measureTakeScore(review: ReturnType<typeof assessNotes>, extraMisses = 0, requireCoverage = false) {
  let total = extraMisses, matched = 0, points = 0;
  for (const { cents, status } of review) {
    if (status === 'insufficientData' && !requireCoverage) continue;
    total++;
    if (cents === null || status === 'wrongNote') continue;
    matched++;
    const excessCents = Math.max(0, Math.abs(cents) - fullCreditCents);
    points += 100 - 50 * excessCents / (maxMatchedCents - fullCreditCents);
  }
  const perfect = extraMisses === 0 && matched > 0 && matched === review.length;
  return { total, matched, perfect, writtenOctave: perfect && review.every(row => row.octave === 0),
    percent: total ? points / total : null };
}

export function takeScore(...args: Parameters<typeof measureTakeScore>) {
  const score = measureTakeScore(...args);
  return { ...score, percent: score.percent === null ? null : Math.round(score.percent * 100) / 100 };
}

/** Extra evidence for badges that the original publication flags cannot establish. */
export function sightSingingExtraBadge(review: ReturnType<typeof assessNotes>, score: ReturnType<typeof takeScore>): SightSingingExtraBadge | undefined {
  if (score.perfect && review.every(({ status }) => status === 'inTune')) return score.writtenOctave ? 5 : 4;
  const total = Math.max(review.length, score.total);
  if (!score.perfect && total > 0 && score.matched * 20 >= total * 19) return 1;
}
