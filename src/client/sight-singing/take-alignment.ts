import type { PitchFrame } from './pitch-feedback';
import { recordingMarginMs } from './recording-latency';
import { reviewSingingPart, scoreSingingPart } from './singing-part';

type Review = ReturnType<typeof reviewSingingPart>;
type Candidate = { delay: number; percent: number | null; matched: number };
export type SingingAlignment = { kind: 'aligned'; delay: number; review: Review; sampleStep: number }
  | { kind: 'insufficientPitch' | 'noPitchMatch' };

export function alignSingingTake(lines: Parameters<typeof reviewSingingPart>[0], frames: PitchFrame[], preset: number): SingingAlignment {
  // Capture produces a regular grid (96 samples, about 2 ms at 44.1/48 kHz).
  const sampleStep = frames.length > 1 ? frames[1].time - frames[0].time : 0;
  if (sampleStep <= 0 || frames.filter(frame => frame.midi !== null).length * sampleStep < .06) return { kind: 'insufficientPitch' };

  const limit = recordingMarginMs;
  const scores = new Map<number, Candidate>();
  const evaluate = (delay: number) => {
    delay = Math.max(-limit, Math.min(limit, delay));
    const cached = scores.get(delay);
    if (cached) return cached;
    const { percent, matched } = scoreSingingPart(lines, frames, (delay - preset) / 1000, sampleStep).score;
    const candidate = { delay, percent, matched };
    scores.set(delay, candidate);
    return candidate;
  };
  const compare = (a: Candidate, b: Candidate) =>
    (b.percent ?? -1) - (a.percent ?? -1) ||
    Math.abs(a.delay - preset) - Math.abs(b.delay - preset);
  const refine = (candidates: Candidate[], radius: number, step: number) => {
    const [first, ...rest] = [...candidates].sort(compare);
    // Keep a second distinct peak so a coarse sample can miss the narrower winner.
    const second = rest.find(candidate => Math.abs(candidate.delay - first.delay) >= 2 * radius);
    return (second ? [first, second] : [first]).flatMap(({ delay }) =>
      Array.from({ length: 1 + 2 * radius / step }, (_, i) => evaluate(delay - radius + i * step)));
  };

  const baseline = evaluate(preset);
  if (baseline.percent !== 100) {
    const coarse = [baseline];
    for (let delay = -limit; delay <= limit; delay += 40) coarse.push(evaluate(delay));
    const medium = refine(coarse, 40, 10);
    refine(medium, 10, 2);
  }
  const { delay, matched } = [...scores.values()].sort(compare)[0];
  return matched > 0
    ? { kind: 'aligned', delay, review: reviewSingingPart(lines, frames, (delay - preset) / 1000, sampleStep), sampleStep }
    : { kind: 'noPitchMatch' };
}
