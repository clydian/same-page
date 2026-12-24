import { ChevronLeft, ChevronRight } from 'lucide-react';
import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { useAppLocale, useMessages } from '../../i18n';
import type { RhythmReview, RhythmReviewPoint } from './review-points';
import type { RhythmTimeline } from './timeline';
import { trackPosition, trackRuler, trackSidePadding, trackStripStyle, trackTime } from './track-axis';
import { RhythmTrackLanes, RhythmTrackRuler } from './track-ruler';

type TrackProps = { review: RhythmReview; timeline: RhythmTimeline; speed: number };
const scoreRow = 33, tapRow = 77, trackHeight = 110;

const TrackContents = memo(function TrackContents({ review, timeline, speed, start, end, selected, onSelect, onFocus, playing }: TrackProps & {
  start: number; end: number; selected: string; onSelect: (key: string) => void; onFocus?: (key: string) => void; playing: boolean;
}) {
  const t = useMessages('practice');
  const ruler = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const strip = ruler.current?.parentElement;
    if (!strip) return;
    // Keep each timestamp in place even when adjacent captions cannot both fit.
    const layout = () => {
      for (const lane of ['score', 'you']) {
        let edge = -Infinity;
        const labels = strip.querySelectorAll<HTMLElement>(`[data-lane="${lane}"] b`);
        const bounds = Array.from(labels, label => ({ label, box: label.getBoundingClientRect() }));
        const active = bounds.find(({ label }) => label.parentElement?.getAttribute('aria-pressed') === 'true');
        for (const { label, box } of bounds) {
          const overlapsActive = active && label !== active.label && box.left < active.box.right + 3 && box.right + 3 > active.box.left;
          const visible = !overlapsActive && box.left >= edge;
          label.style.visibility = visible ? 'visible' : 'hidden';
          if (visible) edge = box.right + 3;
        }
      }
    };
    const observer = new ResizeObserver(layout);
    observer.observe(strip);
    layout();
    return () => observer.disconnect();
  }, [review, start, end, selected, t]);
  const bounds = useMemo(() => ({ start, end }), [start, end]);
  const lines = useMemo(() => trackRuler(timeline, speed), [timeline, speed]);
  const x = (time: number) => `${trackPosition(time, bounds) * 100}%`;
  return <>
    <svg ref={ruler} className="rhythm-track-lines" aria-hidden="true" width="100%" height={trackHeight}>
      <RhythmTrackRuler lines={lines} bounds={bounds} height={trackHeight} />
      {review.targets.map(({ time, tapTime, status, key }) => tapTime !== null &&
        <line key={key} className="rhythm-connection" data-status={status} data-selected={selected === key}
          x1={x(time)} x2={x(tapTime)} y1={scoreRow} y2={tapRow} />)}
    </svg>
    {(['score', 'you'] as const).flatMap(lane => {
      const label = t(lane === 'score' ? 'rhythm.scoreLane' : 'rhythm.youLane');
      const lanePoints = lane === 'score' ? review.targets : review.taps;
      return lanePoints.map(({ key, time, status }, index) => {
        return <button className="rhythm-track-point" type="button" key={`${lane}:${index}`} data-lane={lane} data-point-index={index}
          data-status={status} aria-pressed={selected === key} disabled={playing}
          aria-label={t('rhythm.trackPoint', { lane: label, number: index + 1, detail: t(`rhythm.${status}`) })}
          style={{ left: x(time), top: lane === 'score' ? scoreRow : tapRow }}
          onClick={event => {
            const frame = event.currentTarget.offsetParent?.getBoundingClientRect();
            if (!event.detail || !frame?.width) { onSelect(key); return; }
            const time = trackTime((event.clientX - frame.left) / frame.width, bounds);
            // Touch targets can overlap. Pick the closest visible point in this row.
            const nearest = lanePoints.reduce((best, item, i) =>
              Math.abs(item.time - time) < Math.abs(lanePoints[best].time - time) ? i : best, index);
            onSelect(lanePoints[nearest].key);
          }} onFocus={() => onFocus?.(key)}>
          <span aria-hidden="true"><i className="rhythm-glyph" /></span>
          {(status === 'missed' || status === 'extra') &&
            <b aria-hidden="true">{t(`rhythm.${status}`)}</b>}
        </button>;
      });
    })}
  </>;
});

export function RhythmReviewTrack({ detailed, review, timeline, speed, start, end, playbackTime, selected, onSelect, onPlay, measure, playing, visitLabel }: TrackProps & {
  start: number; end: number;
  playbackTime: number | null;
  detailed: boolean;
  measure: RhythmTimeline['measures'][number];
  onPlay?: (visit: number, restart?: boolean, key?: string) => void;
  playing: boolean;
  selected: RhythmReviewPoint;
  onSelect: (key: string) => void;
  visitLabel: (visit: number) => string;
}) {
  const t = useMessages('practice');
  const { locale } = useAppLocale();
  const viewport = useRef<HTMLDivElement>(null), axis = useRef<HTMLDivElement>(null);
  const { points } = review;
  const note = 'tapTime' in selected ? selected : undefined;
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
          <div ref={axis} className="rhythm-track-axis" style={{ height: trackHeight }} onClick={onPlay ? event => {
            if ((event.target as Element).closest('button')) return;
            const frame = event.currentTarget.getBoundingClientRect();
            const time = trackTime((event.clientX - frame.left) / frame.width, { start, end });
            const bar = timeline.measures.find(item => time * speed < item.end) ?? timeline.measures.at(-1);
            if (bar) onPlay(bar.visit);
          } : undefined}>
            {onPlay && <div className="rhythm-track-selection" aria-hidden="true" style={{
              left: `${trackPosition(Math.max(0, measure.start / speed), { start, end }) * 100}%`,
              width: `${(measure.end - Math.max(0, measure.start)) / speed / (end - start) * 100}%`,
            }} />}
            <TrackContents review={review} timeline={timeline} speed={speed} start={start} end={end} selected={selected.visit === measure.visit ? selected.key : ''} onFocus={onPlay ? undefined : onSelect}
              onSelect={onPlay ? key => {
                const point = points.find(item => item.key === key);
                if (point) onPlay(point.visit, true, key);
              } : onSelect} playing={playing && !onPlay} />
            {playbackTime !== null && <span className="rhythm-track-cursor" aria-hidden="true" style={{ left: `${trackPosition(playbackTime, { start, end }) * 100}%` }} />}
          </div>
        </div>
      </div>
    </div>
    <div className="rhythm-track-detail">
      <output data-status={selected.status} hidden={selected.visit !== measure.visit}>
        <span>{visitLabel(selected.visit)}</span>{' · '}
        {detailed && note?.errorBeats != null && note.errorMs !== null
          ? <><b>{t(`rhythm.${note.status}`)}</b>{' '}
            <strong>{t('rhythm.milliseconds', { ms: msFormatter.format(note.errorMs) })}</strong>{' '}
            <small>({t('rhythm.noteBeats', { beats: beatFormatter.format(note.errorBeats) })})</small></>
          : <b>{t(`rhythm.${selected.status}`)}</b>}
      </output>
      <button type="button" className="icon-button" aria-label={t('rhythm.previousPoint')}
        disabled={playing || index === 0} onClick={() => onSelect(points[index - 1].key)}><ChevronLeft size={18} aria-hidden="true" /></button>
      <button type="button" className="icon-button" aria-label={t('rhythm.nextPoint')}
        disabled={playing || index >= points.length - 1} onClick={() => onSelect(points[index + 1].key)}><ChevronRight size={18} aria-hidden="true" /></button>
    </div>
  </div>;
}
