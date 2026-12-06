import { useEffect, useRef, useState } from 'react';
import { useMessages } from '../../i18n';
import { emptyTapTempo, recordTap } from './tap-tempo';

const toBpm = (interval: number) => Math.round(60_000 / interval);

function TempoPlot({ readings, stable }: { readings: readonly number[]; stable: number | null }) {
  const t = useMessages('practice');
  // Keep the guide visible before the first reading, with the same footprint as the plot.
  if (readings.length === 0) return <div className="metronome-tap-chart" aria-hidden="true">
    <div className="metronome-tap-plot" />
  </div>;

  const values = stable === null ? readings : [...readings, stable];
  const low = Math.max(0, Math.floor((Math.min(...values) - 5) / 5) * 5);
  const high = Math.ceil((Math.max(...values) + 5) / 5) * 5;
  const position = (bpm: number) => `${(high - bpm) * 100 / (high - low)}%`;
  return <div className="metronome-tap-chart" role="img"
    aria-label={t('standaloneMetronome.tempoChart', { readings: readings.join(', ') })}>
    <div className="metronome-tap-scale" aria-hidden="true">
      <span>{t('standaloneMetronome.tapBpm', { bpm: high })}</span>
      <span>{t('standaloneMetronome.tapBpm', { bpm: low })}</span>
    </div>
    <div className="metronome-tap-plot" aria-hidden="true">
      {stable !== null && <span className="metronome-tap-line" style={{ top: position(stable) }} />}
      {readings.map((bpm, index) => <span key={index} className="metronome-tap-point"
        data-recent={index === readings.length - 1 || undefined}
        style={{ insetInlineStart: `${(index + 1) * 100 / 9}%`, top: position(bpm) }} />)}
    </div>
  </div>;
}

export function TapTempoPanel({ onExit, onApply }: { onExit: () => void; onApply: (bpm: number) => void }) {
  const t = useMessages('practice');
  const [tap, setTap] = useState(emptyTapTempo);
  const pad = useRef<HTMLButtonElement>(null);
  const readings = tap.intervals.map(toBpm);
  const latest = readings.at(-1) ?? null;
  const stable = tap.estimate === null ? null : toBpm(tap.estimate);
  const label = (bpm: number | null) => bpm === null ? '—' : t('standaloneMetronome.tapBpm', { bpm });

  useEffect(() => { pad.current?.focus({ preventScroll: true }); }, []);

  return <section className="metronome-tap" aria-label={t('standaloneMetronome.tapTitle')}>
    <div className="metronome-tap-summary">
      <dl className="metronome-tap-readings">
        <div>
          <dt>{t('standaloneMetronome.latestTempo')}</dt>
          <dd data-tap-reading="latest">{label(latest)}</dd>
        </div>
        <div>
          <dt>{t('standaloneMetronome.stableTempo')}</dt>
          <dd data-tap-reading="stable" aria-live="polite" aria-atomic="true">{label(stable)}</dd>
        </div>
      </dl>
      <TempoPlot readings={readings} stable={stable} />
      <div className="metronome-tap-actions">
        <button type="button" className="secondary-button" onClick={onExit}>{t('standaloneMetronome.exitTapTempo')}</button>
        <button type="button" className="primary-button" disabled={stable === null}
          onClick={() => { if (stable !== null) onApply(stable); }}>{t('standaloneMetronome.applyTempo')}</button>
      </div>
    </div>
    <button ref={pad} type="button" className="metronome-tap-button" onClick={event => {
      const time = event.timeStamp;
      setTap(previous => recordTap(previous, time));
    }} onKeyDown={event => {
      if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
    }}>
      <span className="metronome-tap-cue">
        {t('standaloneMetronome.tap')}
        {tap.count > 0 && <span aria-hidden="true" className="metronome-tap-count">{tap.count}</span>}
      </span>
    </button>
  </section>;
}
