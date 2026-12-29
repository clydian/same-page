import type { midi, model } from '@coderline/alphatab';
import { playbackMeasureLabel, type PlaybackMeasureVisit } from './playback-measures.ts';

export interface PlayerMeasure { index: number; sourceIndex?: number; label: string; number?: string; visit?: number; startTick: number; endTick: number }

type PlaybackBar = Pick<midi.MasterBarTickLookup, 'masterBar' | 'start' | 'end'>;
type MeasureRange = { start: number; end: number };

/** Index the expanded playback order, including repeated and Opus visits. */
export function createPlaybackMeasureIndex(
  bars: readonly PlaybackBar[], visits: readonly PlaybackMeasureVisit[], sourceIndex: (bar: model.MasterBar) => number,
) {
  const bySource = new Map<number, PlayerMeasure[]>();
  const measures = bars.map((bar, index): PlayerMeasure => {
    const visit = visits[index];
    const source = sourceIndex(bar.masterBar);
    const measure = { index, sourceIndex: source, ...visit, label: playbackMeasureLabel(visit), startTick: bar.start, endTick: bar.end };
    const occurrences = bySource.get(source);
    if (occurrences) occurrences.push(measure);
    else bySource.set(source, [measure]);
    return measure;
  });

  return {
    measures,
    atTick(tick: number): PlayerMeasure | undefined {
      // Engine starts are ordered by playback time. At equal ticks use the last visit.
      let start = 0, end = measures.length;
      while (start < end) {
        const middle = Math.floor((start + end) / 2);
        if (measures[middle].startTick <= tick) start = middle + 1;
        else end = middle;
      }
      return measures[start - 1];
    },
    nearestVisit(source: number, current: number, loop: MeasureRange | null): PlayerMeasure | undefined {
      const occurrences = bySource.get(source);
      if (!occurrences) return;
      let nearest: PlayerMeasure | undefined;
      let inLoop: PlayerMeasure | undefined;
      let nearestDistance = Infinity, loopDistance = Infinity;
      for (const measure of occurrences) {
        const distance = Math.abs(measure.index - current);
        // Equal distances keep the earlier visit in playback order.
        if (distance < nearestDistance) { nearest = measure; nearestDistance = distance; }
        if (loop && measure.index >= loop.start && measure.index <= loop.end && distance < loopDistance) {
          inLoop = measure;
          loopDistance = distance;
        }
      }
      return inLoop ?? nearest;
    },
  };
}
