import type { PracticeClick } from '../playback/practice-metronome';
import type { RhythmScore } from './scoring';

export function rhythmReplayEvents(score: Pick<RhythmScore, 'targets' | 'taps'>, from: number): PracticeClick[] {
  return [
    ...score.targets.map(({ time }) => ({ time, accent: 0 as const })),
    ...score.taps.map(({ time }) => ({ time, accent: 1 as const })),
  ].filter(click => click.time >= from).sort((a, b) => a.time - b.time)
    .map(click => ({ ...click, time: click.time - from }));
}

/** A dry transient has finished before two taps 15 ms apart begin to overlap. */
export function rhythmReplaySamples(rate: number, reference: boolean) {
  const duration = .012;
  const output = new Float32Array(Math.round(rate * duration));
  const [fundamental, harmonic, mix] = reference ? [1320, 2540, .34] : [590, 1730, .23];
  let squared = 0;
  for (let index = 0; index < output.length; index++) {
    const time = index / rate, phase = 2 * Math.PI * time;
    const envelope = Math.min(1, time / .00055) * (1 - time / duration) ** 2;
    const sample = (Math.sin(phase * fundamental) + mix * Math.sin(phase * harmonic)) * envelope;
    output[index] = sample;
    squared += sample * sample;
  }
  const gain = .115 / Math.sqrt(squared / output.length);
  return output.map(sample => sample * gain);
}
