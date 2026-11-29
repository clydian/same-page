import { ChevronLeft, ChevronRight } from 'lucide-react';
import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { useAppLocale, useMessages } from '../../i18n';
import { reviewPlaybackBounds } from './replay';
import { rhythmTapKey, rhythmTargetKey, type RhythmReviewPoint } from './review-points';
import type { RhythmScore } from './scoring';
import type { RhythmTimeline } from './timeline';
import { trackPosition, trackRuler, trackSidePadding, trackStripStyle, trackTime } from './track-axis';
import { RhythmTrackLanes, RhythmTrackRuler } from './track-ruler';

type TrackProps = { score: RhythmScore; timeline: RhythmTimeline; speed: number };
const scoreRow = 22, tapRow = 66, trackHeight = 88;

const TrackContents = memo(function TrackContents({ score, timeline, speed, start, end, selected, onSelect }: TrackProps & {
  start: number; end: number; selected: string; onSelect: (key: string) => void;
}) {
  const t = useMessages('practice');
  const bounds = useMemo(() => ({ start, end }), [start, end]);
  const lines = useMemo(() => trackRuler(timeline, speed), [timeline, speed]);
  const x = (time: number) => `${trackPosition(time, bounds) * 100}%`;
  return <>
    <svg className="rhythm-track-lines" aria-hidden="true" width="100%" height={trackHeight}>
      <RhythmTrackRuler lines={lines} bounds={bounds} height={trackHeight} />
      {score.targets.map(({ time, tapTime, status }, index) => tapTime !== null &&
        <line key={index} className="rhythm-connection" data-status={status} data-selected={selected === rhythmTargetKey(index)}
          x1={x(time)} x2={x(tapTime)} y1={scoreRow} y2={tapRow} />)}
    </svg>
    {(['score', 'you'] as const).flatMap(lane => {
      const label = t(lane === 'score' ? 'rhythm.scoreLane' : 'rhythm.youLane');
      const lanePoints = lane === 'score' ? score.targets : score.taps;
      const keyAt = (index: number) => lane === 'score' ? rhythmTargetKey(index) : rhythmTapKey(index, score.taps[index].targetIndex);
      return lanePoints.map((point, index) => {
        const key = keyAt(index);
        return <button className="rhythm-track-point" type="button" key={`${lane}:${index}`} data-lane={lane} data-point-index={index}
          data-status={point.status} aria-pressed={selected === key}
          aria-label={t('rhythm.trackPoint', { lane: label, number: index + 1, detail: t(`rhythm.${point.status}`) })}
          style={{ left: x(point.time), top: lane === 'score' ? scoreRow : tapRow }}
          onClick={event => {
            const frame = event.currentTarget.offsetParent?.getBoundingClientRect();
            if (!event.detail || !frame?.width) { onSelect(key); return; }
            const time = trackTime((event.clientX - frame.left) / frame.width, bounds);
            // Touch targets can overlap. Pick the closest visible point in this row.
            const nearest = lanePoints.reduce((best, item, i) =>
              Math.abs(item.time - time) < Math.abs(lanePoints[best].time - time) ? i : best, index);
            onSelect(keyAt(nearest));
          }} onFocus={() => onSelect(key)}>
          <span aria-hidden="true"><i className="rhythm-glyph" /></span>
        </button>;
      });
    })}
  </>;
});

export function RhythmReviewTrack({ score, timeline, speed, playbackTime, points, selected, onSelect, visitLabel }: TrackProps & {
  playbackTime: number | null;
  points: readonly RhythmReviewPoint[];
  selected: RhythmReviewPoint;
  onSelect: (key: string) => void;
  visitLabel: (visit: number) => string;
}) {
  const t = useMessages('practice');
  const { locale } = useAppLocale();
  const viewport = useRef<HTMLDivElement>(null), axis = useRef<HTMLDivElement>(null);
  const { start, end } = reviewPlaybackBounds(score, timeline.duration / speed);
  const note = selected.targetIndex === undefined ? undefined : score.targets[selected.targetIndex];
  const counterpart = note?.tapTime ?? selected.time;
  const index = points.indexOf(selected);
  useLayoutEffect(() => {
    const host = viewport.current, strip = axis.current;
    if (!host || !strip) return;
    const offset = (time: number) => trackPosition(time, { start, end }) * strip.clientWidth;
    const first = playbackTime ?? Math.min(selected.time, counterpart);
    const last = playbackTime ?? Math.max(selected.time, counterpart);
    if (offset(first) < host.scrollLeft || offset(last) + trackSidePadding * 2 > host.scrollLeft + host.clientWidth) {
      host.scrollLeft = Math.max(0, offset(first) - (playbackTime === null ? host.clientWidth * .2 : 8));
    }
  }, [playbackTime, selected.time, counterpart, start, end]);
  const beatFormatter = new Intl.NumberFormat(locale, { signDisplay: 'always', maximumFractionDigits: 3 });
  const msFormatter = new Intl.NumberFormat(locale, { signDisplay: 'always', maximumFractionDigits: 1 });
  return <div className="rhythm-track">
    <div className="rhythm-track-grid">
      <RhythmTrackLanes />
      <div ref={viewport} className="rhythm-track-viewport" role="region" tabIndex={0} aria-label={t('rhythm.track')}>
        <div className="rhythm-track-strip" style={trackStripStyle({ start, end })}>
          <div ref={axis} className="rhythm-track-axis" style={{ height: trackHeight }}>
            <TrackContents score={score} timeline={timeline} speed={speed} start={start} end={end} selected={selected.key} onSelect={onSelect} />
            {playbackTime !== null && <span className="rhythm-track-cursor" aria-hidden="true" style={{ left: `${trackPosition(playbackTime, { start, end }) * 100}%` }} />}
          </div>
        </div>
      </div>
    </div>
    <div className="rhythm-track-detail">
      <output>
        <span>{visitLabel(selected.visit)}</span>{' · '}
        {note?.errorBeats != null && note.errorMs !== null
          ? <>{t(note.errorMs < 0 ? 'rhythm.early' : note.errorMs > 0 ? 'rhythm.late' : 'rhythm.onTime')}{' '}
            {t('rhythm.noteDifference', { beats: beatFormatter.format(note.errorBeats), ms: msFormatter.format(note.errorMs) })}</>
          : t(`rhythm.${selected.status}`)}
      </output>
      <button type="button" className="icon-button" aria-label={t('rhythm.previousPoint')}
        disabled={index === 0} onClick={() => onSelect(points[index - 1].key)}><ChevronLeft size={18} aria-hidden="true" /></button>
      <button type="button" className="icon-button" aria-label={t('rhythm.nextPoint')}
        disabled={index >= points.length - 1} onClick={() => onSelect(points[index + 1].key)}><ChevronRight size={18} aria-hidden="true" /></button>
    </div>
  </div>;
}
