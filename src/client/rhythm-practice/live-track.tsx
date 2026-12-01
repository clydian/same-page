import { memo, useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { useMessages } from '../../i18n';
import { rhythmOpeningStart, type RhythmRunTiming } from './scoring';
import type { RhythmTimeline } from './timeline';
import { trackPosition, trackRuler, trackSidePadding, trackStripStyle, trackTime } from './track-axis';
import { RhythmTrackLanes, RhythmTrackRuler } from './track-ruler';

export type RhythmLiveTrackHandle = { advance: (time: number) => void; addTap: (time: number) => void };
const height = 48, chunk = 4;
type Range = { from: number; until: number };

function linesInRange<T extends { time: number }>(items: readonly T[], { from, until }: Range) {
  const indexAt = (time: number) => {
    let first = 0, last = items.length;
    while (first < last) {
      const middle = (first + last) >>> 1;
      if (items[middle].time < time) first = middle + 1;
      else last = middle;
    }
    return first;
  };
  return items.slice(indexAt(from), indexAt(until));
}

export const RhythmLiveTrack = memo(function RhythmLiveTrack({ timeline, timing, delay, ref }: {
  timeline: RhythmTimeline; timing: RhythmRunTiming; delay: number; ref: Ref<RhythmLiveTrackHandle>;
}) {
  const t = useMessages('practice');
  const openingStart = rhythmOpeningStart(timing, delay);
  const start = Math.min(openingStart, rhythmOpeningStart(timing, 0), -delay / 1000), end = timing.end;
  const bounds = useMemo(() => ({ start, end }), [start, end]);
  const viewport = useRef<HTMLDivElement>(null), axis = useRef<HTMLDivElement>(null), cursor = useRef<HTMLSpanElement>(null);
  const size = useRef({ axis: 0, viewport: 0 }), scrollLeft = useRef(0);
  const currentTime = useRef(-Infinity);
  const rangeRef = useRef({ from: start, until: start + chunk * 2 });
  const [range, setRange] = useState(() => ({ from: start, until: start + chunk * 2 }));
  const [taps, setTaps] = useState<{ index: number; time: number }[]>([]);
  const nextTap = useRef(0);
  const allLines = useMemo(() => trackRuler(timeline, timing.speed), [timeline, timing.speed]);
  const allTargets = useMemo(() => timeline.targets.map(({ time }, index) => ({ time: time / timing.speed, index })), [timeline, timing.speed]);
  const lines = useMemo(() => linesInRange(allLines, range), [allLines, range]);
  const targets = useMemo(() => linesInRange(allTargets, range), [allTargets, range]);

  const advance = useCallback((time: number) => {
    currentTime.current = time;
    const host = viewport.current, playhead = cursor.current;
    const { axis: width, viewport: viewportWidth } = size.current;
    if (!host || !playhead || !width || !viewportWidth) return;
    const x = trackPosition(Math.max(start, Math.min(time, end)), bounds) * width;
    const waiting = time < openingStart;
    if (playhead.hidden !== waiting) playhead.hidden = waiting;
    if (!waiting) playhead.style.transform = `translateX(${x}px)`;
    const left = Math.max(0, Math.min(x + trackSidePadding - viewportWidth * .3, width + trackSidePadding * 2 - viewportWidth));
    if (Math.abs(scrollLeft.current - left) >= 1) {
      scrollLeft.current = left;
      host.scrollLeft = left;
    }
    const bucket = Math.floor((trackTime(left / width, bounds) - start) / chunk);
    const visible = trackTime(viewportWidth / width, bounds) - start;
    // Keep at most the visible buckets plus their neighbors. Only the playhead
    // and scroll position move each frame; score points are stable in a bucket.
    const from = start + (bucket - 1) * chunk;
    const until = start + (bucket + Math.ceil(visible / chunk) + 2) * chunk;
    if (from !== rangeRef.current.from || until !== rangeRef.current.until) {
      rangeRef.current = { from, until };
      setRange(rangeRef.current);
      setTaps(points => points.filter(point => point.time >= from));
    }
  }, [bounds, end, openingStart, start]);
  useLayoutEffect(() => {
    const host = viewport.current, inner = axis.current;
    if (!host || !inner) return;
    const measure = () => {
      size.current = { axis: inner.clientWidth, viewport: host.clientWidth };
      scrollLeft.current = host.scrollLeft;
      advance(currentTime.current);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    observer.observe(inner);
    measure();
    return () => observer.disconnect();
  }, [advance]);
  useImperativeHandle(ref, () => ({
    advance,
    addTap(time) {
      const index = nextTap.current++;
      if (time >= rangeRef.current.from) setTaps(previous => [...previous, { index, time }]);
    },
  }), [advance]);

  return <div className="rhythm-track-grid rhythm-live-track" role="img" aria-label={t('rhythm.track')}>
    <RhythmTrackLanes />
    <div ref={viewport} className="rhythm-track-viewport" aria-hidden="true">
      <div className="rhythm-track-strip" style={trackStripStyle(bounds)}>
        <div ref={axis} className="rhythm-track-axis" style={{ height }}>
          <svg className="rhythm-track-lines" width="100%" height={height}>
            <RhythmTrackRuler lines={lines} bounds={bounds} height={height} />
          </svg>
          {targets.map(({ index, time }) => <i key={index} className="rhythm-live-point" data-lane="score"
            style={{ left: `${trackPosition(time, bounds) * 100}%` }} />)}
          {taps.map(({ index, time }) => <i key={index} className="rhythm-live-point" data-lane="you"
            style={{ left: `${trackPosition(time, bounds) * 100}%` }} />)}
          <span ref={cursor} className="rhythm-track-cursor" hidden />
        </div>
      </div>
    </div>
  </div>;
});
