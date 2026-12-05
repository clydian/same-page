import { maxBpm, minBpm } from './pattern';

const windowSize = 8;
const previousWeight = .8;
const bucketCount = 256;
const logMin = Math.log(minBpm);
const logStep = Math.log(maxBpm / minBpm) / (bucketCount - 1);
const kernelWidth = .055;
const fastest = 60_000 / maxBpm;
const slowest = 60_000 / minBpm;
const near = (a: number, b: number) => Math.max(a, b) <= 1.12 * Math.min(a, b);
const inRange = (value: number) => value >= fastest * .95 && value <= slowest * 1.05;

export type TapTempo = {
  lastTap: number | null;
  count: number;
  intervals: readonly number[];
  estimate: number | null;
  density: Float64Array | null;
};

export const emptyTapTempo: TapTempo = { lastTap: null, count: 0, intervals: [], estimate: null, density: null };

function updateDensity(previous: Float64Array | null, interval: number) {
  // Equal spacing in log BPM gives a tap the same relative timing tolerance
  // across tempos. All the kernels have the same area in that space.
  const center = Math.log(60_000 / interval);
  const scores = new Float64Array(bucketCount);
  let peak = 0;
  for (let index = 0; index < scores.length; index++) {
    const distance = (logMin + index * logStep - center) / kernelWidth;
    const kernel = Math.exp(-.5 * distance ** 2);
    scores[index] = previousWeight * (previous?.[index] ?? 0) + (1 - previousWeight) * kernel;
    if (scores[index] > scores[peak]) peak = index;
  }

  // Refine the peak between bins for display and for comparing nearby intervals.
  let offset = 0;
  if (peak > 0 && peak < scores.length - 1) {
    const left = scores[peak - 1], middle = scores[peak], right = scores[peak + 1];
    offset = .5 * (left - right) / (left - 2 * middle + right);
  }
  return { scores, interval: Math.max(fastest, Math.min(slowest, 60_000 / Math.exp(logMin + (peak + offset) * logStep))) };
}

function confirmedEstimate(intervals: readonly number[], candidate: number, previous: number | null) {
  const agrees = (interval: number) => inRange(interval) && near(interval, candidate);
  if (previous === null) return intervals.filter(agrees).length >= 2 ? candidate : null;
  if (near(candidate, previous)) return candidate;

  // A stray tap can split one real beat into two short intervals. Require
  // three consecutive intervals before showing a substantially different tempo.
  const tail = intervals.slice(-3);
  return tail.length === 3 && tail.every(agrees) ? candidate : previous;
}

export function recordTap(state: TapTempo, time: number): TapTempo {
  const interval = state.lastTap === null ? Infinity : time - state.lastTap;
  if (interval <= 0) return state;
  // Accept valid slow taps and leave room for a missed beat at an established tempo.
  if (interval > Math.max(slowest * 1.2, (state.estimate ?? 0) * 2.15)) {
    return { ...emptyTapTempo, lastTap: time, count: 1 };
  }

  const intervals = [...state.intervals, interval].slice(-windowSize);
  const next = { ...state, lastTap: time, count: state.count + 1, intervals };
  if (!inRange(interval)) return next;
  const density = updateDensity(state.density, interval);
  return { ...next, density: density.scores, estimate: confirmedEstimate(intervals, density.interval, state.estimate) };
}
