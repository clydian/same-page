import { rhythmLatencyLimit, type RhythmBadge } from '../../shared/rhythm-results';

export type RhythmStatus = 'onTime' | 'early' | 'late' | 'missed' | 'extra';
export type RhythmTargetTiming = { time: number; beatSeconds: number };
export type RhythmRunTiming = { speed: number; opening: { time: number; window: number } | null; end: number };
export type RhythmScore = {
  targets: { time: number; status: Exclude<RhythmStatus, 'extra'>; errorMs: number | null; errorBeats: number | null; tapTime: number | null; points: number }[];
  taps: { time: number; status: Exclude<RhythmStatus, 'missed'>; targetIndex?: number }[];
  counts: Record<RhythmStatus, number>;
  points: number;
};

const epsilon = 1e-9;
const exact = .01;
const pairWindow = (beat: number) => Math.max(beat * .2, Math.min(.25, beat * .45));
const latencySlack = rhythmLatencyLimit / 1000;

export function lockRhythmTiming(speed: number, duration: number, targets: readonly RhythmTargetTiming[]): RhythmRunTiming {
  const first = targets[0];
  const opening = first.time <= epsilon ? { time: first.time, window: pairWindow(first.beatSeconds) } : null;
  const end = targets.reduce((end, target) => Math.max(end, target.time + pairWindow(target.beatSeconds)), duration / speed);
  return { speed, opening, end };
}

export function rhythmElapsed(eventStamp: number, startStamp: number) {
  // Legacy WebKit event timestamps can use the epoch instead of the time origin.
  const stamp = eventStamp > 1e12 ? eventStamp - performance.timeOrigin : eventStamp;
  return (stamp - startStamp) / 1000;
}

export const captureEnd = (timing: RhythmRunTiming) => timing.end + latencySlack;

export function rhythmOpeningStart(timing: RhythmRunTiming, delayMs: number) {
  const { opening } = timing;
  return opening ? Math.min(0, opening.time - opening.window + delayMs / 1000) : 0;
}

export function acceptsRhythmTap(time: number, timing: RhythmRunTiming) {
  return time >= rhythmOpeningStart(timing, -rhythmLatencyLimit) && time <= captureEnd(timing);
}

export function compensatedRhythmTap(raw: number, timing: RhythmRunTiming, delayMs: number) {
  const time = raw - delayMs / 1000;
  const countIn = raw < 0, { opening } = timing;
  // Keep the input's count-in role when calibration moves it across zero.
  if (time > timing.end + epsilon || countIn && (!opening || Math.abs(time - opening.time) >= opening.window - epsilon)) return;
  return { time, countIn };
}

function rhythmPoints(errorBeats: number, windowBeats: number, onTimeBeats: number) {
  // A very close neighbor can narrow the on-time window below the fixed full-score window.
  if (errorBeats <= exact + epsilon) return 100;
  if (errorBeats <= onTimeBeats + epsilon) return 50 + 50 * (onTimeBeats - Math.min(errorBeats, onTimeBeats)) / (onTimeBeats - exact);
  return 50 * Math.max(0, (windowBeats - errorBeats) / (windowBeats - onTimeBeats));
}

type Pair = { target: number; tap: number; sum: number; count: number; error: number; distance: number; points: number; onTime: boolean; previous?: Pair };
const better = (a: Pair, b?: Pair) => !b || a.sum > b.sum + epsilon ||
  Math.abs(a.sum - b.sum) <= epsilon && (a.count > b.count || a.count === b.count && a.error < b.error - epsilon);

/** Preserve order and maximize total note points. Dense hits retain their closest useful pairing. */
export function scoreRhythm(targets: readonly RhythmTargetTiming[], recorded: readonly number[], timing: RhythmRunTiming, delayMs = 0): RhythmScore {
  const taps = recorded.flatMap(raw => {
    if (!acceptsRhythmTap(raw, timing)) return [];
    const tap = compensatedRhythmTap(raw, timing, delayMs);
    return tap ? [tap] : [];
  }).sort((a, b) => a.time - b.time);
  const tree: (Pair | undefined)[] = Array(taps.length + 1);
  // Publish all candidates for one target together so it can't be paired twice.
  const bestBefore = (end: number) => {
    let best: Pair | undefined;
    for (let i = end; i > 0; i -= i & -i) {
      const pair = tree[i];
      if (pair && better(pair, best)) best = pair;
    }
    return best;
  };
  for (const [target, { time, beatSeconds }] of targets.entries()) {
    const window = pairWindow(beatSeconds), lo = time - window - epsilon, hi = time + window + epsilon;
    // Leave room for points to fall to zero at the original pairing boundary.
    const onTime = Math.min(Math.max(beatSeconds * .1, .04), window * .9);
    const before = targets[target - 1], after = targets[target + 1];
    const early = (before ? Math.min(onTime, (time - before.time) * .4) : onTime) / beatSeconds;
    const late = (after ? Math.min(onTime, (after.time - time) * .4) : onTime) / beatSeconds;
    // The window can grow after a tempo change. Its left edge is not monotonic.
    let from = 0, until = taps.length;
    while (from < until) {
      const mid = Math.floor((from + until) / 2);
      if (taps[mid].time < lo) from = mid + 1;
      else until = mid;
    }
    const candidates: Pair[] = [];
    for (let tap = from; tap < taps.length && taps[tap].time <= hi; tap++) {
      if (taps[tap].countIn && target !== 0) continue;
      const previous = bestBefore(tap), distance = taps[tap].time - time, error = Math.abs(distance) / beatSeconds;
      const onTimeBeats = distance < 0 ? early : late;
      const points = rhythmPoints(error, window / beatSeconds, onTimeBeats);
      if (points <= epsilon) continue;
      candidates.push({ target, tap, sum: (previous?.sum ?? 0) + points, count: (previous?.count ?? 0) + 1,
        error: (previous?.error ?? 0) + error, distance, points, onTime: error <= onTimeBeats + epsilon, previous });
    }
    for (const pair of candidates) for (let i = pair.tap + 1; i < tree.length; i += i & -i) {
      if (better(pair, tree[i])) tree[i] = pair;
    }
  }
  const counts = { onTime: 0, early: 0, late: 0, missed: 0, extra: 0 };
  const notes: RhythmScore['targets'] = targets.map(({ time }) => ({ time, status: 'missed', errorMs: null, errorBeats: null, tapTime: null, points: 0 }));
  const marks: RhythmScore['taps'] = taps.map(({ time }) => ({ time, status: 'extra' }));
  const best = bestBefore(taps.length);
  for (let pair = best; pair; pair = pair.previous) {
    const { target, tap, distance, points } = pair;
    const status = pair.onTime ? 'onTime' : distance < 0 ? 'early' : 'late';
    notes[target] = { ...notes[target], status, errorMs: distance * 1000, errorBeats: distance / targets[target].beatSeconds,
      tapTime: taps[tap].time, points };
    marks[tap] = { ...marks[tap], status, targetIndex: target };
  }
  const scoredTaps = marks.filter((mark, index) => !taps[index].countIn || mark.status !== 'extra');
  for (const note of notes) counts[note.status]++;
  counts.extra = scoredTaps.filter(mark => mark.status === 'extra').length;
  const points = Math.round((best?.sum ?? 0) * 100 / (targets.length + counts.extra)) / 100;
  return { targets: notes, taps: scoredTaps, counts, points };
}

export function rhythmBadgeForScore({ targets, counts }: RhythmScore): RhythmBadge | undefined {
  if (!targets.length) return;
  if (counts.extra === 0 && targets.every(note => note.points === 100)) return 'perfect';
  if (counts.extra === 0 && counts.onTime === targets.length) return 'all';
  if (counts.onTime * 100 >= (targets.length + counts.extra) * 95) return 'near';
}
