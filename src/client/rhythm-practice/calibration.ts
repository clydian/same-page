import { rhythmLatencyLimit } from '../../shared/rhythm-results';

export const calibrationBeatMs = 750;
export const calibrationGoal = 16;
const stableRadiusMs = 50;
const epsilon = 1e-7;

export function medianOffset(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

export type CalibrationRun = { beat: number; offsets: number[] };
export function matchCalibrationTap(previous: CalibrationRun | undefined, elapsedMs: number): CalibrationRun | undefined {
  if (!Number.isFinite(elapsedMs)) return;
  // Half-open intervals give each timestamp exactly one nearest beat.
  const beat = Math.round(elapsedMs / calibrationBeatMs);
  if (beat < 0 || (previous && beat <= previous.beat)) return;
  const offset = elapsedMs - beat * calibrationBeatMs;
  return { beat, offsets: previous && beat === previous.beat + 1 ? [...previous.offsets, offset] : [offset] };
}

export function estimateCalibration(offsets: readonly number[]) {
  // The slice is in arrival order before sorting for the signed median.
  const middle = offsets.slice(3, 13);
  const median = medianOffset(middle);
  const outOfRange = Math.abs(median) > rhythmLatencyLimit + epsilon;
  const ms = outOfRange ? Math.sign(median) * Math.ceil(Math.abs(median)) : Math.round(median) || 0;
  // Count against the same whole-ms center and radius the user sees. Include
  // ties and all points covered by rounding the radius up.
  const deviations = middle.map(offset => Math.abs(offset - ms)).sort((a, b) => a - b);
  const radius = Math.ceil(deviations[7] - epsilon) || 0;
  const within = deviations.filter(offset => offset <= radius + epsilon).length;
  return { ms, radius, within, outOfRange, stable: radius <= stableRadiusMs };
}
