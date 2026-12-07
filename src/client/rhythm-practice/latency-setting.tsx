import { useMessages } from '../../i18n';
import { rhythmLatencyLimit } from '../../shared/rhythm-results';
import { LatencyStepper, PracticeDelayModeSelect, type PracticeDelayMode } from '../playback/practice-delay-controls';

export function RhythmLatencySetting({ value, mode, setValue, setMode }: {
  value: number; mode: PracticeDelayMode; setValue: (value: number) => void; setMode: (mode: PracticeDelayMode) => void;
}) {
  const t = useMessages('practice');
  const title = t('rhythm.latencyTitle');
  return <div className="challenge-latency-controls" data-show-direction>
    <PracticeDelayModeSelect label={title} mode={mode} onChange={setMode} />
    {mode === 'auto' ? <small>{t('rhythm.delayAutoHelp')}</small> : <>
      <LatencyStepper value={value} onChange={setValue} min={-rhythmLatencyLimit} max={rhythmLatencyLimit}
        label={t('rhythm.delayFixed')} showDirection
        direction={value === 0 ? t('sight.latency.zero') : t(value > 0 ? 'rhythm.latencyEarlier' : 'rhythm.latencyLater', { ms: Math.abs(value) })}
        displayValue={t('sight.latency.value', { ms: value })} />
      {value !== 0 && <div className="challenge-latency-actions">
        <button type="button" className="secondary-button challenge-latency-reset" onClick={() => setValue(0)}>{t('sight.latency.reset')}</button>
      </div>}
    </>}
  </div>;
}
