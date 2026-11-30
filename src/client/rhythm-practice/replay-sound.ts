import type { PracticeClick } from '../playback/practice-metronome';
import type { PlaybackNote } from '../sight-singing/melody';
import type { RhythmScore } from './scoring';

export function rhythmReplayEvents(score: Pick<RhythmScore, 'taps'>, from: number): PracticeClick[] {
  return score.taps.filter(({ time }) => time >= from).map(({ time }) => ({ time: time - from, accent: 0 }));
}

export function rhythmReplayNotes(notes: PlaybackNote[], from: number) {
  return notes.filter(note => note.end > from)
    .map(note => ({ ...note, start: Math.max(0, note.start - from), end: note.end - from }));
}

/** A dry transient has finished before two taps 15 ms apart begin to overlap. */
export function rhythmReplaySamples(rate: number, reference: boolean) {
  const duration = .012;
  const output = new Float32Array(Math.round(rate * duration));
  const [fundamental, overtone, mix] = reference ? [1320, 2540, .34] : [2250, 4250, .23];
  let squared = 0;
  for (let index = 0; index < output.length; index++) {
    const time = index / rate, phase = 2 * Math.PI * time;
    const envelope = Math.min(1, time / .00055) * (1 - time / duration) ** 2;
    const sample = (Math.sin(phase * fundamental) + mix * Math.sin(phase * overtone)) * envelope;
    output[index] = sample;
    squared += sample * sample;
  }
  const gain = .115 / Math.sqrt(squared / output.length);
  return output.map(sample => sample * gain);
}
