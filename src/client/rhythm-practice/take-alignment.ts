import { rhythmLatencyLimit } from '../../shared/rhythm-results';
import { scoreRhythm, type RhythmRunTiming, type RhythmScore, type RhythmTargetTiming } from './scoring';

const minimumAlignmentPairs = 6;
const maximumDriftMs = 18;
const minimumPairMarginMs = 12;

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
  const center = medianOffset(pairs.map(pair => pair.errorMs));
  const mad = medianOffset(pairs.map(pair => Math.abs(pair.errorMs - center)));
  if (mad > maximumDriftMs) return;
  const radius = Math.max(minimumPairMarginMs, Math.min(35, mad * 2.5));
  const inliers = pairs.filter(pair => Math.abs(pair.errorMs - center) <= radius);
  if (inliers.length < .8 * pairs.length) return;
  const half = Math.floor(inliers.length / 2);
  const first = medianOffset(inliers.slice(0, half).map(pair => pair.errorMs));
  const last = medianOffset(inliers.slice(half).map(pair => pair.errorMs));
  if (Math.abs(first - last) > maximumDriftMs) return;
  return { seed, inliers, pairs: pairs.length, effective: seed + medianOffset(inliers.map(pair => pair.errorMs)) };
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
  if (!best || best.inliers.length < .8 * mostPairs || fits.some(fit => fit.inliers.length === best.inliers.length &&
    fit.pairs === best.pairs && Math.abs(fit.effective - best.effective) > minimumPairMarginMs)) return { kind: 'unclear' };
  const { effective, inliers, seed } = best;
  if (Math.abs(effective) > rhythmLatencyLimit + 1e-7) return { kind: 'outOfRange' };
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
