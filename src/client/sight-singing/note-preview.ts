import { visitClock } from '@same-page/player/playback-measures';
import { targetPitches, type Melody, type MelodyScore } from './melody';
import { samePart, type Part } from './notation-score';
import type { SingingLine, SingingPart } from './singing-part';

export type NotationNoteHit = Part & { midi: number; bar: number; beatIndex: number };

export function startingPitch(lines: readonly SingingLine[]) {
  let first: { hit: NotationNoteHit; start: number; duration: number } | undefined;
  for (const { voice, melody } of lines) {
    const note = melody.notes.find(note => note.start >= melody.leadIn);
    if (note?.beatIndex === undefined || first && first.start <= note.start) continue;
    const { bar, beatIndex, midi, start, end } = note;
    first = { hit: { ...voice, bar, beatIndex, midi }, start, duration: end - start };
  }
  return first;
}

export function previewDuration(document: MelodyScore, parts: SingingPart[], range: Melody, hit: NotationNoteHit, speed: number) {
  const line = parts.find(part => part.lines[0].voice.track === hit.track)?.lines.find(line => samePart(hit, line.voice));
  const matches = (beat: { bar: number; beatIndex?: number }) => beat.bar === hit.bar && beat.beatIndex === hit.beatIndex;
  // A tied attack sounds through its continuations. A tapped continuation starts at its own beat.
  const note = line?.melody.notes.find(note => matches(note) && targetPitches(note).includes(hit.midi));
  if (note) return (note.end - note.start) / speed;
  const beat = line?.melody.staffBeats.find(beat => matches(beat) && beat.pitches.includes(hit.midi));
  if (beat) return (beat.end - beat.start) / speed;
  if (range.measures.some(bar => bar.clip)) return;

  // Full scores also expose accompaniment staves and ornaments outside the singable lines.
  const measure = range.measures.find(measure => measure.bar === hit.bar);
  const source = document.score.tracks[hit.track]?.staves[hit.staff]?.bars[hit.bar]?.voices[hit.voice]?.beats[hit.beatIndex];
  if (!measure || !source) return;
  const bar = document.bars[measure.visit];
  const { toSeconds } = visitClock(bar, document.score.tempo, 0);
  const start = bar.start + source.playbackStart;
  return (toSeconds(start + source.playbackDuration) - toSeconds(start)) / speed;
}
