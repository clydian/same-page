import type { RhythmScore } from './scoring';
import type { RhythmTimeline } from './timeline';

type ReviewTarget = RhythmScore['targets'][number] & { key: string; visit: number; beatIndex: number };
type ReviewTap = Pick<RhythmScore['taps'][number], 'time' | 'status'> & { key: string };
export type RhythmReviewPoint = ReviewTarget | (ReviewTap & { visit: number });

function rhythmVisitAt(timeline: RhythmTimeline, time: number) {
  return (timeline.measures.find(measure => time < measure.end) ?? timeline.measures.at(-1)!).visit;
}

export function buildRhythmReview(score: RhythmScore, timeline: RhythmTimeline, speed: number) {
  const targets: ReviewTarget[] = score.targets.map((target, index) => {
    const { visit, beatIndex } = timeline.targets[index];
    return { ...target, key: `target:${index}`, visit, beatIndex };
  });
  const points: RhythmReviewPoint[] = [...targets];
  // Paired taps use the score target's key and its inspection point. Only
  // unmatched taps add their own point to chronological navigation.
  const taps: ReviewTap[] = score.taps.map(({ time, status, targetIndex }, index) => {
    if (targetIndex !== undefined) return { time, status, key: targets[targetIndex].key };
    const point = { time, status, key: `tap:${index}`, visit: rhythmVisitAt(timeline, time * speed) };
    points.push(point);
    return point;
  });
  return { targets, taps, points: points.sort((a, b) => a.time - b.time) };
}

export type RhythmReview = ReturnType<typeof buildRhythmReview>;
