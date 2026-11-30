import { rhythmLatencyLimit } from '../../shared/rhythm-results';
import { scoreRhythm, type RhythmRunTiming, type RhythmScore, type RhythmTargetTiming } from './scoring';

const minimumAlignmentPairs = 6;
const maximumDriftMs = 18;
const minimumPairMarginMs = 12;

export type TakeAlignment = { kind: 'aligned'; delay: number; shift: number; score: RhythmScore } |
  { kind: 'unclear' | 'unneeded' | 'outOfRange' };

function medianOffset(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

function hasAlignmentCoverage(score: RhythmScore) {
  const pairs = score.targets.length - score.counts.missed;
  // Both endpoints help distinguish a steady offset from a skipped beat in a
  // repeating pattern.
  return pairs >= minimumAlignmentPairs && pairs >= .75 * score.targets.length && pairs >= .8 * score.taps.length &&
    score.targets[0].tapTime !== null && score.targets.at(-1)?.tapTime !== null;
}

export function alignRhythmTake(targets: readonly RhythmTargetTiming[], taps: readonly number[], timing: RhythmRunTiming,
  baseline: number, original: RhythmScore): TakeAlignment {
  if (!hasAlignmentCoverage(original)) return { kind: 'unclear' };
  const pairs = original.targets.flatMap(({ errorMs, tapTime }, index) =>
    errorMs === null || tapTime === null ? [] : [{ index, errorMs, tapTime }]);
  const center = medianOffset(pairs.map(pair => pair.errorMs));
  const mad = medianOffset(pairs.map(pair => Math.abs(pair.errorMs - center)));
  if (mad > maximumDriftMs) return { kind: 'unclear' };
  const radius = Math.max(minimumPairMarginMs, Math.min(35, mad * 2.5));
  const inliers = pairs.filter(pair => Math.abs(pair.errorMs - center) <= radius);
  if (inliers.length < minimumAlignmentPairs || inliers.length < .8 * pairs.length) return { kind: 'unclear' };
  const half = Math.floor(inliers.length / 2);
  const first = medianOffset(inliers.slice(0, half).map(pair => pair.errorMs));
  const last = medianOffset(inliers.slice(half).map(pair => pair.errorMs));
  if (Math.abs(first - last) > maximumDriftMs || inliers.some(({ index, tapTime, errorMs }) =>
    [targets[index - 1], targets[index + 1]].some(neighbor => neighbor &&
      Math.abs(tapTime - neighbor.time) * 1000 - Math.abs(errorMs) < minimumPairMarginMs))) return { kind: 'unclear' };

  const effective = baseline + medianOffset(inliers.map(pair => pair.errorMs));
  if (Math.abs(effective) > rhythmLatencyLimit + 1e-7) return { kind: 'outOfRange' };
  const delay = Math.round(effective) || 0;
  const shift = delay - baseline;
  if (Math.abs(shift) < 2) return { kind: 'unneeded' };
  const score = scoreRhythm(targets, taps, timing, delay);
  // An offset must explain the same physical taps, not assemble a new cluster
  // from different attacks after the clock shift.
  if (inliers.some(({ index, tapTime }) => {
    const adjusted = score.targets[index].tapTime;
    return adjusted === null || Math.abs((tapTime - adjusted) * 1000 - shift) > .001;
  })) return { kind: 'unclear' };
  return { kind: 'aligned', delay, shift, score };
}
