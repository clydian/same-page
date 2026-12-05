import { Play, Square } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { useMessages } from '../../i18n';
import { TaskHeader } from '../components/task-header';
import { useExitLayer } from '../navigation/navigation-context';
import { RhythmAudioRun } from '../rhythm-practice/audio-run';
import { MeterControls } from './meter-controls';
import { playMetronome } from './metronome-audio';
import { commonMeters, maxBpm, metronomePattern, minBpm, type Meter, type Pulse, type Subdivision } from './pattern';
import { TapTempoPanel } from './tap-tempo-panel';
import './metronome.css';

const tempoSteps = [-10, -1, 1, 10];
const boundBpm = (value: number) => Math.max(minBpm, Math.min(maxBpm, value));

export default function MetronomePage() {
  const { choirId } = useParams();
  const { search } = useLocation();
  return <Metronome renderHeader={(title, onBack) =>
    <TaskHeader title={title} backTo={`${choirId ? `/choirs/${choirId}` : ''}/tools${search}`} onBack={onBack} />
  } />;
}

export function Metronome({ renderHeader }: { renderHeader: (title: string, onBack?: () => void) => ReactNode }) {
  const t = useMessages('practice');
  const [bpm, setBpm] = useState(120);
  const [entry, setEntry] = useState<string | null>(null);
  const [meter, setMeter] = useState<Meter>(commonMeters[2]);
  const [subdivision, setSubdivision] = useState<Subdivision>('off');
  const [running, setRunning] = useState(false);
  const [tapping, setTapping] = useState(false);
  const tapControl = useRef<HTMLButtonElement>(null);
  const restoreTapFocus = useRef(false);
  const [pulse, setPulse] = useState<Pulse | null>(null);
  const [audioError, setAudioError] = useState(false);
  const pattern = useMemo(() => metronomePattern(meter, subdivision), [meter, subdivision]);
  const latest = useRef({ bpm, pulses: pattern.pulses });
  const audio = useRef<RhythmAudioRun | null>(null);
  const configure = useRef<ReturnType<typeof playMetronome> | null>(null);

  const dispose = useCallback(() => {
    audio.current?.close();
    audio.current = null;
    configure.current = null;
  }, []);

  const stop = useCallback(() => {
    dispose();
    setRunning(false);
    setPulse(null);
  }, [dispose]);

  function leaveTapTempo() {
    setTapping(false);
  }

  useExitLayer(tapping, 'overlay', () => {
    leaveTapTempo();
    return true;
  });

  useLayoutEffect(() => {
    if (tapping) {
      restoreTapFocus.current = true;
      window.scrollTo(0, 0);
    } else if (restoreTapFocus.current) {
      restoreTapFocus.current = false;
      tapControl.current?.focus();
    }
  }, [tapping]);

  useEffect(() => {
    const hide = () => { if (document.visibilityState === 'hidden') stop(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', stop);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', stop);
      dispose();
    };
  }, [dispose, stop]);

  useEffect(() => {
    latest.current = { bpm, pulses: pattern.pulses };
    configure.current?.(latest.current);
  }, [bpm, pattern]);

  async function toggle() {
    if (audio.current) { stop(); return; }
    setAudioError(false);
    const interrupted = () => { stop(); setAudioError(true); };
    let run: RhythmAudioRun | undefined;
    try {
      run = new RhythmAudioRun(interrupted);
      audio.current = run;
      setRunning(true);
      const current = run;
      await current.prepare(async () => undefined, () => {
        configure.current = playMetronome(current, latest.current, setPulse);
      });
    } catch {
      if (!run || audio.current === run) interrupted();
    }
  }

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
  if (tapping) {
    return <div className="app-page metronome-page metronome-tap-page" data-no-native-selection onKeyDown={event => {
      if (event.key === 'Escape') leaveTapTempo();
    }}>
      {renderHeader(t('standaloneMetronome.tapTitle'), leaveTapTempo)}
      <main className="page-shell metronome-layout">
        <TapTempoPanel onExit={leaveTapTempo}
          onApply={next => { setBpm(next); leaveTapTempo(); }} />
      </main>
    </div>;
  }

  return <div className="app-page metronome-page" data-no-native-selection>
    {renderHeader(t('metronome'))}
    <main className="page-shell metronome-layout">
      <section className="metronome-player" aria-label={t('standaloneMetronome.playback')}>
        <div className="metronome-speed">
          <div className="metronome-bpm">
            <label htmlFor="metronome-bpm" className="visually-hidden">BPM</label>
            <input id="metronome-bpm" type="text" inputMode="numeric" maxLength={3} value={entry ?? bpm}
              aria-describedby="metronome-unit" onChange={event => setEntry(event.target.value)} onBlur={commitBpm}
              onFocus={event => event.currentTarget.select()}
              onKeyDown={event => {
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key === 'Escape') setEntry(null);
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
        <div className="metronome-pulses" aria-hidden="true" data-grouped={pattern.unequal || undefined}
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
        </div>
        <button type="button" className="primary-button metronome-transport" onClick={() => { void toggle(); }}>
          <TransportIcon size={19} fill="currentColor" aria-hidden="true" />{t(running ? 'standaloneMetronome.stop' : 'standaloneMetronome.start')}
        </button>
        {audioError && <p className="metronome-error" role="alert">{t('standaloneMetronome.audioError')}</p>}
      </section>
      <MeterControls meter={meter} groups={pattern.groups} subdivision={subdivision} subdivisions={pattern.subdivisions}
        onMeter={selectMeter} onSubdivision={setSubdivision} tapControl={tapControl}
        onTapTempo={() => { stop(); setTapping(true); }} />
    </main>
  </div>;
}
