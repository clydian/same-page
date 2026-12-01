import { memo } from 'react';
import { useMessages } from '../../i18n';
import { trackPosition, type RhythmTrackBounds, type RulerLine } from './track-axis';

export const RhythmTrackRuler = memo(function RhythmTrackRuler({ lines, bounds, height }: {
  lines: readonly RulerLine[]; bounds: RhythmTrackBounds; height: number;
}) {
  return lines.map(({ key, time, bar }) => {
    const x = `${trackPosition(time, bounds) * 100}%`;
    return <line key={key} className={bar ? 'rhythm-bar-line' : 'rhythm-beat-line'} x1={x} x2={x} y1="2" y2={height - 2} />;
  });
});

export function RhythmTrackLanes() {
  const t = useMessages('practice');
  return <div className="rhythm-track-lanes" aria-hidden="true">
    <span>{t('rhythm.scoreLane')}</span><span>{t('rhythm.youLane')}</span>
  </div>;
}
