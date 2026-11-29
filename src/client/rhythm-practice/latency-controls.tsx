import { useMessages } from '../../i18n';
import { rhythmLatencyLimit } from '../../shared/rhythm-results';
import { PracticeHelp } from '../playback/practice-setting';
import { LatencyStepper } from '../sight-singing/challenge-latency-setting';

export function RhythmLatencyControls({ value, onChange, onDone }: {
  value: number; onChange: (value: number) => void; onDone?: () => void;
}) {
  const t = useMessages('practice');
  const title = t('rhythm.latencyTitle');
  const direction = value === 0 ? t('sight.latency.zero')
    : t(value > 0 ? 'rhythm.latencyEarlier' : 'rhythm.latencyLater', { ms: Math.abs(value) });
  return <div className="challenge-latency-controls" data-show-direction="true">
    <LatencyStepper value={value} onChange={onChange} limit={rhythmLatencyLimit} label={title} direction={direction} showDirection />
    <div className="challenge-latency-actions">
      <PracticeHelp title={title}>{t('rhythm.latencyHelp')}</PracticeHelp>
      <button type="button" className="secondary-button challenge-latency-reset" disabled={value === 0}
        onClick={() => onChange(0)}>{t('sight.latency.reset')}</button>
      {onDone && <button type="button" className="secondary-button" onClick={onDone}>{t('sight.latency.done')}</button>}
    </div>
  </div>;
}
