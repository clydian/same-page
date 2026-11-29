import { memo, useEffect, useRef, useState } from 'react';
import { useAppLocale, useMessages } from '../../i18n';
import { reviewPlaybackBounds } from './replay';
import type { RhythmScore, RhythmStatus } from './scoring';
import type { RhythmTimeline } from './timeline';

type Point = { time: number; status: RhythmStatus; targetIndex?: number };
type PickedPoint = { lane: 'score' | 'you'; index: number };
type TrackProps = { score: RhythmScore; timeline: RhythmTimeline; speed: number };
const pixelsPerSecond = 180;

function pointsFor(score: RhythmScore, lane: PickedPoint['lane']): readonly Point[] {
  return lane === 'score' ? score.targets : score.taps;
}

function position(time: number, start: number, end: number) {
  return (time - start) / (end - start) * 100;
}

const TrackContents = memo(function TrackContents({ score, timeline, speed, start, end, selected, select }: TrackProps & {
  start: number; end: number; selected?: PickedPoint; select: (point: PickedPoint) => void;
}) {
  const t = useMessages('practice');
  const { locale } = useAppLocale();
  const beats = new Intl.NumberFormat(locale, { maximumFractionDigits: 3, signDisplay: 'always' });
  const millis = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, signDisplay: 'always' });
  const x = (time: number) => position(time, start, end);
  const finalMeasure = timeline.measures.at(-1);
  const closesBar = !finalMeasure?.clip || finalMeasure.clip.until === finalMeasure.clip.duration;
  const connections = score.targets.flatMap(({ time, tapTime, errorBeats }) => tapTime === null || errorBeats === null ? []
    : [{ target: time, tap: tapTime, at: (time + tapTime) / 2, error: errorBeats }]);
  return <>
    <svg className="rhythm-track-lines" aria-hidden="true" width="100%" height="86">
      {timeline.clicks.map(({ time }, index) =>
        <line key={index} className="rhythm-beat-line" x1={`${x(time / speed)}%`} x2={`${x(time / speed)}%`} y1="2" y2="84" />)}
      {timeline.measures.filter(measure => !measure.clip?.from).map(({ start, visit }) =>
        <line key={visit} className="rhythm-bar-line" x1={`${x(start / speed)}%`} x2={`${x(start / speed)}%`} y1="2" y2="84" />)}
      {closesBar && <line className="rhythm-bar-line" x1={`${x(timeline.duration / speed)}%`} x2={`${x(timeline.duration / speed)}%`} y1="2" y2="84" />}
      {connections.map(({ target, tap }, index) =>
        <line key={index} className="rhythm-connection" x1={`${x(target)}%`} x2={`${x(tap)}%`} y1="19" y2="67" />)}
    </svg>
    {connections.map(({ at, error }, index) => {
      const prior = connections[index - 1]?.at ?? -Infinity, next = connections[index + 1]?.at ?? Infinity;
      if (Math.min(at - prior, next - at) * pixelsPerSecond < 66 || (at - start) * pixelsPerSecond < 26 ||
        (end - at) * pixelsPerSecond < 26) return null;
      return <span className="rhythm-track-difference" aria-hidden="true" key={index} style={{ left: `${x(at)}%` }}>
        {t('rhythm.beatDelta', { beats: beats.format(error) })}
      </span>;
    })}
    {(['score', 'you'] as const).flatMap(lane => pointsFor(score, lane).map((point, index) => {
      const note = score.targets[lane === 'score' ? index : point.targetIndex ?? -1];
      const label = note?.errorMs != null && note.errorBeats !== null
        ? t('rhythm.noteDifference', { beats: beats.format(note.errorBeats), ms: millis.format(note.errorMs) })
        : t(`rhythm.${point.status}`);
      return <button className="rhythm-track-point" type="button" key={`${lane}:${index}`} data-lane={lane} data-point-index={index}
        data-status={point.status} aria-pressed={selected?.lane === lane && selected.index === index}
        aria-label={t('rhythm.trackPoint', { lane: t(lane === 'score' ? 'rhythm.scoreLane' : 'rhythm.youLane'), number: index + 1, detail: label })}
        style={{ left: `${x(point.time)}%` }} onClick={() => select({ lane, index })} onFocus={() => select({ lane, index })}>
        <i aria-hidden="true" />
      </button>;
    }))}
  </>;
});

export function RhythmReviewTrack({ score, timeline, speed, playbackTime }: TrackProps & { playbackTime: number | null }) {
  const t = useMessages('practice');
  const { locale } = useAppLocale();
  const [selected, setSelected] = useState<PickedPoint>();
  const viewport = useRef<HTMLDivElement>(null), axis = useRef<HTMLDivElement>(null);
  const { start, end } = reviewPlaybackBounds(score, timeline.duration / speed);
  useEffect(() => {
    if (playbackTime === null || !axis.current || !viewport.current) return;
    const host = viewport.current, x = position(playbackTime, start, end) / 100 * axis.current.clientWidth + 22;
    if (x > host.scrollLeft + host.clientWidth - 16 || x < host.scrollLeft + 22) host.scrollLeft = Math.max(0, x - 30);
  }, [playbackTime, start, end]);
  const point = selected && pointsFor(score, selected.lane)[selected.index];
  const note = point && selected && score.targets[selected.lane === 'score' ? selected.index : point.targetIndex ?? -1];
  const step = (delta: number) => {
    const lane = selected?.lane ?? 'score', index = selected?.index ?? -1;
    const next = index + delta;
    if (!pointsFor(score, lane)[next]) return;
    setSelected({ lane, index: next });
    viewport.current?.querySelector(`[data-lane="${lane}"][data-point-index="${next}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  const beatFormatter = new Intl.NumberFormat(locale, { signDisplay: 'always', maximumFractionDigits: 3 });
  const msFormatter = new Intl.NumberFormat(locale, { signDisplay: 'always', maximumFractionDigits: 1 });
  return <div className="rhythm-track">
    <div className="rhythm-track-grid">
      <div className="rhythm-track-lanes" aria-hidden="true">
        <span>{t('rhythm.scoreLane')}</span><span>{t('rhythm.youLane')}</span>
      </div>
      <div ref={viewport} className="rhythm-track-viewport" role="region" tabIndex={0} aria-label={t('rhythm.track')}>
        <div className="rhythm-track-strip" style={{ minWidth: (end - start) * pixelsPerSecond + 44 }}>
          <div ref={axis} className="rhythm-track-axis">
            <TrackContents score={score} timeline={timeline} speed={speed} start={start} end={end} selected={selected} select={setSelected} />
            {playbackTime !== null && <span className="rhythm-track-cursor" aria-hidden="true" style={{ left: `${position(playbackTime, start, end)}%` }} />}
          </div>
        </div>
      </div>
    </div>
    {point && selected && <div className="rhythm-track-detail">
      <output>
        {t('rhythm.noteNumber', { lane: t(selected.lane === 'score' ? 'rhythm.scoreLane' : 'rhythm.youLane'), number: selected.index + 1 })}
        {' · '}{note?.errorBeats != null && note.errorMs !== null
          ? <>{t(note.errorMs < 0 ? 'rhythm.early' : note.errorMs > 0 ? 'rhythm.late' : 'rhythm.onTime')}{' '}
            {t('rhythm.noteDifference', { beats: beatFormatter.format(note.errorBeats), ms: msFormatter.format(note.errorMs) })}</>
          : t(`rhythm.${point.status}`)}
      </output>
      <button type="button" className="icon-button" aria-label={t('rhythm.previousPoint')}
        disabled={selected.index === 0} onClick={() => step(-1)}>‹</button>
      <button type="button" className="icon-button" aria-label={t('rhythm.nextPoint')}
        disabled={selected.index >= pointsFor(score, selected.lane).length - 1} onClick={() => step(1)}>›</button>
    </div>}
  </div>;
}
