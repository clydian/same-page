import { Play, Square } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMessages } from '../../i18n';
import { useExitLayer } from '../navigation/navigation-context';
import { MeterControls } from './meter-controls';
import { commonMeters, maxBpm, meterName, metronomePattern, minBpm, type Meter, type Subdivision } from './pattern';
import { useMetronomeAudio } from './use-metronome-audio';
import { TapTempoPanel } from './tap-tempo-panel';
import './metronome.css';

const tempoSteps = [-10, -1, 1, 10];
const boundBpm = (value: number) => Math.max(minBpm, Math.min(maxBpm, value));

export default function Metronome({ renderHeader, hidden = false, minimized = false }: {
  renderHeader?: (title: string, onBack?: () => void) => ReactNode;
  hidden?: boolean;
  minimized?: boolean;
}) {
  const standalone = Boolean(renderHeader);
  const t = useMessages('practice');
  const [bpm, setBpm] = useState(120);
  const [entry, setEntry] = useState<string | null>(null);
  const [meter, setMeter] = useState<Meter>(commonMeters[2]);
  const [subdivision, setSubdivision] = useState<Subdivision>('off');
  const [tapping, setTapping] = useState(false);
  const tapControl = useRef<HTMLButtonElement>(null);
  const restoreTapFocus = useRef(false);
  const pattern = useMemo(() => metronomePattern(meter, subdivision), [meter, subdivision]);
  const { running, pulse, audioError, toggle, stop } = useMetronomeAudio(bpm, pattern.pulses);

  function leaveTapTempo() {
    setTapping(false);
  }

  useExitLayer(tapping && !hidden && !minimized, 'overlay', () => {
    leaveTapTempo();
    return true;
  });

  useLayoutEffect(() => {
    if (tapping) {
      restoreTapFocus.current = true;
      if (standalone) window.scrollTo(0, 0);
    } else if (restoreTapFocus.current) {
      restoreTapFocus.current = false;
      tapControl.current?.focus({ preventScroll: !standalone });
    }
  }, [tapping, standalone]);

  function commitBpm() {
    if (entry !== null && /^\d+$/.test(entry.trim())) setBpm(boundBpm(Number(entry)));
    setEntry(null);
  }

  function selectMeter(next: Meter) {
    const nextPattern = metronomePattern(next, subdivision);
    if (!nextPattern.subdivisions.includes(subdivision)) setSubdivision('off');
    if (meter.numerator === next.numerator && meter.denominator === next.denominator &&
        pattern.groups.join() === nextPattern.groups.join()) return;
    setMeter(next);
  }

  const unit = t(`standaloneMetronome.units.${pattern.unit}`);
  const activePulse = pulse && pattern.pulses.includes(pulse) ? pulse : null;
  const TransportIcon = running ? Square : Play;
  const pulses = <div className="metronome-pulses" aria-hidden="true" data-grouped={pattern.unequal || undefined}
    style={{ gridTemplateColumns: pattern.unequal ? pattern.groups.map(group => `minmax(0, ${group}fr)`).join(' ')
      : `repeat(${Math.min(8, pattern.groups.length)}, auto)` }}>
    {pattern.counts.map((count, beat) => <div key={beat} className="metronome-pulse"
      data-downbeat={beat === 0 || undefined} data-active={activePulse?.beat === beat || undefined}>
      <span className="metronome-pulse-mark" />
      {count > 1 && <div className="metronome-pulse-parts">
        {Array.from({ length: count }, (_, part) => <i key={part}
          data-active={activePulse?.beat === beat && activePulse.part === part || undefined} />)}
      </div>}
    </div>)}
  </div>;
  const content = tapping
    ? <TapTempoPanel onExit={leaveTapTempo} onApply={next => { setBpm(next); leaveTapTempo(); }} />
    : <>
      <section className="metronome-player" aria-label={t('standaloneMetronome.playback')}>
        <div className="metronome-speed">
          <div className="metronome-bpm">
            <label htmlFor="metronome-bpm" className="visually-hidden">BPM</label>
            <input id="metronome-bpm" type="text" inputMode="numeric" maxLength={3} value={entry ?? bpm}
              aria-describedby="metronome-unit" onChange={event => setEntry(event.target.value)} onBlur={commitBpm}
              onFocus={event => event.currentTarget.select()}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || (event.key === 'Enter' && event.nativeEvent.keyCode === 229)) return;
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key === 'Escape') { event.preventDefault(); setEntry(null); }
              }} />
            <span id="metronome-unit">{t('standaloneMetronome.bpmUnit', { unit })}</span>
          </div>
          <div className="metronome-speed-controls">
            {tempoSteps.map(step => <button key={step} type="button" className="metronome-step"
              aria-label={t(step < 0 ? 'standaloneMetronome.slower' : 'standaloneMetronome.faster', { amount: Math.abs(step) })}
              disabled={step < 0 ? bpm <= minBpm : bpm >= maxBpm}
              onClick={() => setBpm(value => boundBpm(value + step))}>
              {`${step < 0 ? '−' : '+'}${Math.abs(step)}`}
            </button>)}
          </div>
        </div>
        {!minimized && pulses}
        <button type="button" className="primary-button metronome-transport" onClick={() => { void toggle(); }}>
          <TransportIcon size={19} fill="currentColor" aria-hidden="true" />{t(running ? 'standaloneMetronome.stop' : 'standaloneMetronome.start')}
        </button>
        {audioError && <p className="metronome-error" role="alert">{t('standaloneMetronome.audioError')}</p>}
      </section>
      <MeterControls meter={meter} groups={pattern.groups} subdivision={subdivision} subdivisions={pattern.subdivisions}
        onMeter={selectMeter} onSubdivision={setSubdivision} tapControl={tapControl}
        onTapTempo={() => { stop(); setTapping(true); }} />
    </>;

  if (!renderHeader) return <div className="metronome-layout reader-metronome" data-no-native-selection
    onKeyDown={event => {
      if (tapping && event.key === 'Escape') { event.preventDefault(); leaveTapTempo(); }
    }}>
    {minimized && <div className="metronome-summary">
      <div><strong>{meterName(meter)}</strong><span>{t('standaloneMetronome.tapBpm', { bpm })}</span></div>
      {pulses}
    </div>}
    <div hidden={minimized}>{content}</div>
  </div>;

  return <div className={`app-page metronome-page${tapping ? ' metronome-tap-page' : ''}`} data-no-native-selection
    onKeyDown={event => { if (tapping && event.key === 'Escape') leaveTapTempo(); }}>
    {renderHeader(t(tapping ? 'standaloneMetronome.tapTitle' : 'metronome'), tapping ? leaveTapTempo : undefined)}
    <main className="page-shell metronome-layout">{content}</main>
  </div>;
}
