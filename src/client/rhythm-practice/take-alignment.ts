import { rhythmLatencyLimit } from '../../shared/rhythm-results';
import { scoreRhythm, type RhythmRunTiming, type RhythmScore, type RhythmTargetTiming } from './scoring';

const minimumAlignmentPairs = 6;
const maximumDriftMs = 18;
const ambiguityMarginMs = 12;
const consensusMs = 40;
const epsilonMs = 1e-7;

export type TakeAlignment = { kind: 'aligned'; delay: number; shift: number; score: RhythmScore } |
  { kind: 'insufficientRhythmEvents' | 'unclear' | 'outOfRange' };

function medianOffset(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

function fitOffset(score: RhythmScore, seed: number) {
  const pairs = score.targets.flatMap(({ errorMs, tapTime }, index) =>
    errorMs === null || tapTime === null ? [] : [{ index, errorMs, tapTime }]);
  if (pairs.length < Math.max(minimumAlignmentPairs, .5 * score.targets.length, .5 * score.taps.length)) return;
  // Fit a constant delay, independently of how many points each match earns.
  const center = medianOffset(pairs.map(pair => pair.errorMs));
  const inliers = pairs.filter(pair => Math.abs(pair.errorMs - center) <= consensusMs + epsilonMs);
  if (inliers.length < .6 * pairs.length || inliers.length <= score.taps.length / 2) return;
  // Compare corresponding taps half a take apart. A steady drift moves
  // most of them in the same direction, unlike alternating early/late taps.
  const half = Math.floor(pairs.length / 2);
  let direction = 0;
  for (let i = 0; i < half; i++) {
    const change = pairs[pairs.length - half + i].errorMs - pairs[i].errorMs;
    if (Math.abs(change) > maximumDriftMs + epsilonMs) direction += Math.sign(change);
  }
  const drifting = Math.abs(direction) > half / 2;
  return { seed, inliers, drifting, pairs: pairs.length, effective: seed + center };
}

export function alignRhythmTake(targets: readonly RhythmTargetTiming[], taps: readonly number[], timing: RhythmRunTiming,
  baseline: number, original: RhythmScore): TakeAlignment {
  if (targets.length < minimumAlignmentPairs || taps.length < minimumAlignmentPairs) return { kind: 'insufficientRhythmEvents' };
  // A saved preset can put real attacks outside the matching window. Probe
  // the same matcher across the safe range before fitting a robust residual.
  const seeds = new Set([baseline]);
  for (let delay = -rhythmLatencyLimit; delay <= rhythmLatencyLimit; delay += 50) seeds.add(delay);
  let mostPairs = 0;
  const fits = [...seeds].flatMap(seed => {
    const score = seed === baseline ? original : scoreRhythm(targets, taps, timing, seed);
    mostPairs = Math.max(mostPairs, targets.length - score.counts.missed);
    const fit = fitOffset(score, seed);
    return fit ? [fit] : [];
  }).sort((a, b) => b.inliers.length - a.inliers.length || b.pairs - a.pairs);
  const best = fits[0];
  // Reject drift on the strongest fit instead of falling through to a
  // weaker fit shifted by a beat. A stray tap can also inflate the pair count.
  if (!best || best.drifting || best.pairs < .8 * mostPairs ||
    fits.some(fit => fit.inliers.length === best.inliers.length && fit.pairs === best.pairs &&
      Math.abs(fit.effective - best.effective) > ambiguityMarginMs)) return { kind: 'unclear' };
  const { effective, inliers, seed } = best;
  if (Math.abs(effective) > rhythmLatencyLimit + epsilonMs) return { kind: 'outOfRange' };
  const delay = Math.round(effective) || 0;
  const shift = delay - baseline;
  const score = delay === baseline ? original : scoreRhythm(targets, taps, timing, delay);
  // An offset must explain the same physical taps, not assemble a new cluster
  // from different attacks after the clock shift.
  if (inliers.some(({ index, tapTime }) => {
    const adjusted = score.targets[index].tapTime;
    return adjusted === null || Math.abs((tapTime - adjusted) * 1000 - (delay - seed)) > .001;
  })) return { kind: 'unclear' };
  return { kind: 'aligned', delay, shift, score };
}
