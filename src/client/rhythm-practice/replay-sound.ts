import { schedulePracticeClick, schedulePracticeClicks, type PracticeClick } from '../playback/practice-metronome';
import type { PlaybackNote } from '../sight-singing/melody';
import type { RhythmScore } from './scoring';

const maxPrescheduledTaps = 256;

export function rhythmReplayEvents(score: Pick<RhythmScore, 'taps'>, from: number): PracticeClick[] {
  return score.taps.filter(({ time }) => time >= from).map(({ time }) => ({ time: time - from, accent: 0 }));
}

export function scheduleRhythmReplayTaps(context: AudioContext, buffer: AudioBuffer, start: number, taps: PracticeClick[],
  output: AudioNode = context.destination) {
  if (taps.length > maxPrescheduledTaps) {
    return schedulePracticeClicks(context, [buffer], start, taps, output, { skipExpired: true });
  }
  // Bound the upfront source count. Closing the replay's context cancels even taps far in the future.
  for (const { time } of taps) schedulePracticeClick(context, buffer, start + time, output);
}

export function rhythmReplayNotes(notes: PlaybackNote[], from: number) {
  return notes.filter(note => note.end > from)
    .map(note => ({ ...note, start: Math.max(0, note.start - from), end: note.end - from }));
}

export { clickSamples as rhythmReplaySamples } from '../playback/click-audio';
