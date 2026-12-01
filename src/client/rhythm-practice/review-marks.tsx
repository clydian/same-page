import type { model, rendering } from '@coderline/alphatab';
import { measureEdge } from '../sight-singing/notation-timing';
import type { Melody, MelodyVoice } from '../sight-singing/melody';
import type { RhythmStatus } from './scoring';

export type RhythmMark = { status: Exclude<RhythmStatus, 'extra'>; visit: number; beatIndex: number; selected: boolean };

export function RhythmReviewMarks({ marks, visits, lookup, score, voice, measures }: {
  marks: readonly RhythmMark[]; visits: ReadonlyMap<number, number>; lookup: rendering.BoundsLookup; score: model.Score;
  voice: Pick<MelodyVoice, 'track' | 'staff' | 'voice'>; measures: Melody['measures'];
}) {
  const byVisit = new Map<number, RhythmMark[]>();
  for (const mark of marks) {
    const group = byVisit.get(mark.visit) ?? [];
    group.push(mark);
    byVisit.set(mark.visit, group);
  }
  return <div className="rhythm-score-marks" aria-hidden="true">
    {measures.flatMap(measure => {
      if (visits.get(measure.bar) !== measure.visit) return [];
      const master = lookup.findMasterBarByIndex(measure.bar), group = byVisit.get(measure.visit);
      if (!master || !group?.length) return [];
      const bar = master.bars.find(item => item.beats.some(beat => {
        const staff = beat.beat.voice.bar.staff;
        return staff.track.index === voice.track && staff.index === voice.staff;
      }));
      if (!bar) return [];
      const left = measure.clip ? measureEdge(master, measure.clip.from, measure.clip.duration) : master.realBounds.x;
      const beats = score.tracks[voice.track].staves[voice.staff].bars[measure.bar].voices[voice.voice]?.beats;
      return group.flatMap(({ status, beatIndex, selected }) => {
        const beat = beats?.[beatIndex], x = beat ? lookup.findBeat(beat)?.onNotesX : undefined;
        if (x === undefined) return [];
        return <span key={`${measure.visit}:${beatIndex}`} data-mark="target" data-status={status} data-selected={selected}
          style={{ left: Math.max(left, x), top: bar.realBounds.y + 3 }}>
          <i className="rhythm-glyph" />
        </span>;
      });
    })}
  </div>;
}
