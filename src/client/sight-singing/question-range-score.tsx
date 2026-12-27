import { AlphaTabApi, LayoutMode, NotationElement, PlayerMode, StaveProfile, type rendering } from '@coderline/alphatab';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMessages } from '../../i18n';
import { notationFontDirectory } from '../../shared/asset-url';
import type { QuestionBeats } from '../../shared/sight-singing';
import { LoadingStatus } from '../components/loading-status';
import { visitWindow, type MelodyScore } from './melody';
import { measureEdge } from './notation-timing';

type TickWindow = ReturnType<typeof visitWindow>;
type Score = MelodyScore['score'];
type RangeRenderer = { api: AlphaTabApi; score?: Score };

function measureRect(bar: rendering.MasterBarBounds, window: TickWindow, duration: number) {
  let left = measureEdge(bar, window.from, duration);
  // For a partial first beat, include the centered whole note without
  // painting all of the leading space as part of the selected duration.
  if (window.from === 0 && window.until < duration) {
    const starts = bar.bars.flatMap(staff => staff.beats.filter(b => b.beat.playbackStart === 0).map(b => b.onNotesX));
    if (starts.length) left = Math.max(left, Math.min(...starts) - 8);
  }
  return { left, top: bar.realBounds.y, width: Math.max(1, measureEdge(bar, window.until, duration) - left), height: bar.realBounds.h };
}

export function QuestionRangeScore({ document, first, last, active, beats }: {
  document: MelodyScore | null; first: number; last: number; active: number; beats: QuestionBeats;
}) {
  const t = useMessages('practice');
  const viewport = useRef<HTMLDivElement>(null), notation = useRef<HTMLDivElement>(null);
  const renderer = useRef<RangeRenderer | null>(null);
  const [rendered, setRendered] = useState<{ score: Score; bounds: rendering.BoundsLookup | null } | null>(null);
  const score = document?.score, bars = document?.bars;
  const ready = rendered !== null && rendered.score === score;
  const layout = ready ? rendered.bounds : null;
  // Merge the selected visits only for drawing their shared printed measure.
  const selected = useMemo(() => {
    const windows = new Map<number, { duration: number; ranges: TickWindow[] }>();
    for (let visit = first; visit <= last; visit++) {
      const bar = bars?.[visit];
      if (!bar) continue;
      const index = bar.masterBar.index;
      const item = windows.get(index) ?? { duration: bar.end - bar.start, ranges: [] };
      item.ranges.push(visitWindow(bar, visit === first ? beats.firstBeat : null, visit === last ? beats.lastBeat : null));
      windows.set(index, item);
    }
    for (const item of windows.values()) {
      const merged: TickWindow[] = [];
      for (const window of item.ranges.sort((a, b) => a.from - b.from)) {
        const previous = merged.at(-1);
        if (previous && previous.until >= window.from) previous.until = Math.max(previous.until, window.until);
        else merged.push(window);
      }
      item.ranges = merged;
    }
    return windows;
  }, [bars, first, last, beats.firstBeat, beats.lastBeat]);
  const activeVisit = bars?.[active], activeBar = activeVisit?.masterBar.index;
  const activeMeasure = activeBar === undefined ? null : layout?.findMasterBarByIndex(activeBar);
  const activeRect = activeMeasure && activeVisit ? measureRect(activeMeasure,
    visitWindow(activeVisit, active === first ? beats.firstBeat : null, active === last ? beats.lastBeat : null), activeVisit.end - activeVisit.start) : null;
  const { left, top, width, height } = activeRect ?? {};

  useEffect(() => {
    if (!notation.current) return;
    // Start the renderer while the selected source is being read. Once it has
    // drawn a score, discard it on selection changes so old worker replies
    // cannot install bounds or notation for the new selection.
    if (renderer.current?.score && renderer.current.score !== score) {
      const { api } = renderer.current;
      renderer.current = null;
      api.destroy();
    }
    if (!renderer.current) {
      const api = new AlphaTabApi(notation.current, {
        core: { fontDirectory: notationFontDirectory, engine: 'svg' },
        display: { scale: .8, layoutMode: LayoutMode.Page, staveProfile: StaveProfile.Score, justifyLastSystem: true },
        player: { playerMode: PlayerMode.Disabled, enableUserInteraction: false },
      });
      api.settings.notation.elements.set(NotationElement.ScoreTitle, false);
      api.settings.notation.elements.set(NotationElement.ScoreSubTitle, false);
      api.updateSettings();
      const instance: RangeRenderer = { api };
      api.postRenderFinished.on(() => {
        if (renderer.current !== instance || !instance.score) return;
        setRendered({ score: instance.score, bounds: api.boundsLookup ?? null });
      });
      renderer.current = instance;
    }
    if (score) {
      renderer.current.score = score;
      renderer.current.api.renderScore(score, score.tracks.map(track => track.index));
    }
  }, [score]);
  useEffect(() => () => {
    const current = renderer.current;
    renderer.current = null;
    current?.api.destroy();
  }, []);

  useLayoutEffect(() => {
    const host = viewport.current;
    if (!host || left === undefined || top === undefined || width === undefined || height === undefined) return;
    const { scrollTop, scrollLeft, clientHeight, clientWidth } = host;
    if (top < scrollTop || top + height > scrollTop + clientHeight) {
      host.scrollTop = top - Math.max(0, (clientHeight - height) / 2);
    }
    if (left < scrollLeft || left + width > scrollLeft + clientWidth) host.scrollLeft = left;
  }, [left, top, width, height]);

  return <div ref={viewport} className="challenge-range-notation" role="region" tabIndex={ready ? 0 : -1} aria-label={t('sight.notation')}>
    {!ready && <LoadingStatus>{t(score ? 'preparingScore' : 'sight.loading')}</LoadingStatus>}
    <div className="challenge-range-sheet" aria-hidden="true" data-loading={!ready || undefined}>
      <div ref={notation} />
      {layout && [...selected].flatMap(([index, { ranges, duration }]) => {
        const bar = layout.findMasterBarByIndex(index);
        return bar ? ranges.map(window => <span key={`${index}:${window.from}`} className="challenge-range-highlight"
          data-bar={index} style={measureRect(bar, window, duration)} />) : [];
      })}
      {activeRect && <span className="challenge-range-active" data-active data-bar={activeBar} style={activeRect} />}
    </div>
  </div>;
}
