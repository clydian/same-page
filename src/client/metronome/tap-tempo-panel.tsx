import { useState } from 'react';
import { useMessages } from '../../i18n';
import { emptyTapTempo, recordTap } from './tap-tempo';
import type { TapTempo } from './tap-tempo';

function IntervalPlot({ intervals, estimate }: Pick<TapTempo, 'intervals' | 'estimate'>) {
  const t = useMessages('practice');
  const values = estimate === null ? intervals : [...intervals, estimate];
  const low = Math.max(0, Math.floor((Math.min(...values) - 35) / 50) * 50);
  const high = Math.ceil((Math.max(...values) + 35) / 50) * 50;
  const position = (ms: number) => `${(high - ms) * 100 / (high - low)}%`;
  return <div className="metronome-tap-chart" role="img"
    aria-label={t('standaloneMetronome.intervalChart', { intervals: intervals.map(ms => Math.round(ms)).join(', ') })}>
    <div className="metronome-tap-scale" aria-hidden="true"><span>{t('standaloneMetronome.tapMillis', { ms: high })}</span><span>{t('standaloneMetronome.tapMillis', { ms: low })}</span></div>
    <div className="metronome-tap-plot" aria-hidden="true">
      {estimate !== null && <span className="metronome-tap-line" style={{ top: position(estimate) }} />}
      {intervals.map((ms, index) => <span key={index} className="metronome-tap-point"
        data-recent={index === intervals.length - 1 || undefined}
        style={{ insetInlineStart: `${(index + 1) * 100 / 9}%`, top: position(ms) }} />)}
    </div>
  </div>;
}

export function TapTempoPanel({ tapUnit, onApply }: { tapUnit?: string; onApply: (bpm: number) => void }) {
  const t = useMessages('practice');
  const [tap, setTap] = useState(emptyTapTempo);
  const { estimate } = tap;
  const bpm = estimate === null ? null : Math.round(60_000 / estimate);

  return <section className="metronome-card metronome-tap" aria-labelledby="metronome-tap">
    <h2 id="metronome-tap">{t('standaloneMetronome.tapTitle')}</h2>
    <div className="metronome-tap-actions">
      <button type="button" className="secondary-button metronome-tap-button" onClick={event => {
        const time = event.timeStamp;
        setTap(previous => recordTap(previous, time));
      }} onKeyDown={event => {
        if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
      }}>
        {t('standaloneMetronome.tap')}{tap.count > 0 && <span aria-hidden="true" className="metronome-tap-count">{tap.count}</span>}
      </button>
      <button type="button" className="secondary-button" disabled={bpm === null}
        aria-describedby="metronome-unit"
        onClick={() => { if (bpm !== null) onApply(bpm); }}>{t('standaloneMetronome.applyTempo')}</button>
    </div>
    <div className="metronome-tap-result" role="status">
      {estimate === null || bpm === null
        ? tapUnit ? t('standaloneMetronome.tapHintUnit', { unit: tapUnit }) : t('standaloneMetronome.tapHint')
        : <>
          <strong>{t('standaloneMetronome.tapBpm', { bpm })}</strong>
          <span>{`≈ ${t('standaloneMetronome.tapMillis', { ms: Math.round(estimate) })}`}</span>
        </>}
    </div>
    {tap.intervals.length > 0 && <IntervalPlot intervals={tap.intervals} estimate={estimate} />}
  </section>;
}
