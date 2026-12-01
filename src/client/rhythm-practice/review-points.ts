import type { RhythmScore, RhythmStatus } from './scoring';
import type { RhythmTimeline } from './timeline';

export type RhythmReviewPoint = {
  key: string;
  time: number;
  visit: number;
  status: RhythmStatus;
  targetIndex?: number;
};

export const rhythmTargetKey = (index: number) => `target:${index}`;
export const rhythmTapKey = (index: number, targetIndex?: number) =>
  targetIndex === undefined ? `tap:${index}` : rhythmTargetKey(targetIndex);

export function rhythmVisitAt(timeline: RhythmTimeline, time: number) {
  return (timeline.measures.find(measure => time < measure.end) ?? timeline.measures.at(-1)!).visit;
}

export function rhythmReviewPoints(score: RhythmScore, timeline: RhythmTimeline, speed: number) {
  const points: RhythmReviewPoint[] = score.targets.map(({ time, status }, index) => ({
    key: rhythmTargetKey(index), time, status, targetIndex: index, visit: timeline.targets[index].visit,
  }));
  score.taps.forEach(({ time, status, targetIndex }, index) => {
    if (targetIndex !== undefined) return;
    points.push({ key: rhythmTapKey(index), time, status, visit: rhythmVisitAt(timeline, time * speed) });
  });
  return points.sort((a, b) => a.time - b.time);
}
