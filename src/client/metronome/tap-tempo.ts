import { maxBpm, minBpm } from './pattern';

const windowSize = 8;
const decay = .72;
const fastest = 60_000 / maxBpm;
const slowest = 60_000 / minBpm;
const near = (a: number, b: number) => Math.max(a, b) <= 1.2 * Math.min(a, b);
const inRange = (value: number) => value >= fastest * .95 && value <= slowest * 1.05;

export type TapTempo = {
  lastTap: number | null;
  count: number;
  intervals: readonly number[];
  estimate: number | null;
};

export const emptyTapTempo: TapTempo = { lastTap: null, count: 0, intervals: [], estimate: null };

function estimateInterval(intervals: readonly number[], previous: number | null) {
  const samples = intervals.map((value, index) => ({
    value, weight: decay ** (intervals.length - 1 - index),
  })).filter(({ value }) => inRange(value));
  const tail = intervals.slice(-3);
  const steady = tail.length === 3 && tail.every(inRange) && near(Math.min(...tail), Math.max(...tail));
  const cluster = (center: number) => samples.filter(({ value }) => near(value, center));
  const weight = (group: typeof samples) => group.reduce((sum, sample) => sum + sample.weight, 0);

  // Use a recent weighted cluster for the first result. Once established,
  // require three consecutive intervals to move to a different cluster.
  // One extra tap can split a beat into two short intervals.
  let group: typeof samples = [];
  if (previous !== null) {
    const center = steady ? [...tail].sort((a, b) => a - b)[1] : previous;
    group = cluster(center);
  } else {
    for (const { value } of samples) {
      const candidate = cluster(value);
      if (candidate.length >= 2 && weight(candidate) >= weight(group)) group = candidate;
    }
  }
  if (!group.length) return previous;
  const mean = group.reduce((sum, sample) => sum + sample.value * sample.weight, 0) / weight(group);
  return Math.max(fastest, Math.min(slowest, mean));
}

export function recordTap(state: TapTempo, time: number): TapTempo {
  const interval = state.lastTap === null ? Infinity : time - state.lastTap;
  if (interval <= 0) return state;
  // Accept valid slow taps and leave room for a missed beat at an established tempo.
  if (interval > Math.max(slowest * 1.2, (state.estimate ?? 0) * 2.15)) {
    return { ...emptyTapTempo, lastTap: time, count: 1 };
  }
  const intervals = [...state.intervals, interval].slice(-windowSize);
  return { lastTap: time, count: state.count + 1, intervals, estimate: estimateInterval(intervals, state.estimate) };
}
