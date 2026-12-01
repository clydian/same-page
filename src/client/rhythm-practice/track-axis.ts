import type { RhythmTimeline } from './timeline';

export type RhythmTrackBounds = { start: number; end: number };
export const trackSidePadding = 22;

export function trackPosition(time: number, { start, end }: RhythmTrackBounds) {
  return (time - start) / (end - start);
}

export function trackTime(position: number, { start, end }: RhythmTrackBounds) {
  return start + position * (end - start);
}

export function trackStripStyle({ start, end }: RhythmTrackBounds) {
  return { minWidth: `calc(${end - start} * var(--rhythm-track-density) + ${trackSidePadding * 2}px)`, paddingInline: trackSidePadding };
}

export type RulerLine = { key: string; time: number; bar?: boolean };
export function trackRuler(timeline: RhythmTimeline, speed: number) {
  const lines: RulerLine[] = timeline.clicks.map(({ time }, index) => ({ key: `beat:${index}`, time: time / speed }));
  for (const { start, visit, clip } of timeline.measures) {
    if (!clip?.from) lines.push({ key: `bar:${visit}`, time: start / speed, bar: true });
  }
  const final = timeline.measures.at(-1)?.clip;
  if (!final || final.until === final.duration) lines.push({ key: 'end', time: timeline.duration / speed, bar: true });
  // Put coincident barlines over beat lines in both tracks.
  return lines.sort((a, b) => a.time - b.time || Number(Boolean(a.bar)) - Number(Boolean(b.bar)));
}
