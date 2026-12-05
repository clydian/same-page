import { Minus, Plus, Play, Square } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { useMessages } from '../../i18n';
import { TaskHeader } from '../components/task-header';
import { RhythmAudioRun } from '../rhythm-practice/audio-run';
import { MeterControls } from './meter-controls';
import { playMetronome } from './metronome-audio';
import { commonMeters, maxBpm, metronomePattern, minBpm, type Meter, type Pulse, type Subdivision } from './pattern';
import { TapTempoPanel } from './tap-tempo-panel';
import './metronome.css';

const boundBpm = (value: number) => Math.max(minBpm, Math.min(maxBpm, value));

export default function MetronomePage() {
  const t = useMessages('practice');
  const { choirId } = useParams();
  const { search } = useLocation();
  const [bpm, setBpm] = useState(120);
  const [entry, setEntry] = useState<string | null>(null);
  const [meter, setMeter] = useState<Meter>(commonMeters[2]);
  const [subdivision, setSubdivision] = useState<Subdivision>('off');
  const [running, setRunning] = useState(false);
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
  return <div className="app-page metronome-page" data-no-native-selection>
    <TaskHeader title={t('metronome')} backTo={`${choirId ? `/choirs/${choirId}` : ''}/tools${search}`} />
    <main className="page-shell metronome-layout">
      <section className="metronome-card metronome-player" aria-label={t('standaloneMetronome.playback')}>
        <div className="metronome-speed">
          <button type="button" className="secondary-button metronome-step" aria-label={t('standaloneMetronome.slower')}
            disabled={bpm <= minBpm} onClick={() => setBpm(value => boundBpm(value - 1))}>
            <Minus size={21} aria-hidden="true" />
          </button>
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
          <button type="button" className="secondary-button metronome-step" aria-label={t('standaloneMetronome.faster')}
            disabled={bpm >= maxBpm} onClick={() => setBpm(value => boundBpm(value + 1))}>
            <Plus size={21} aria-hidden="true" />
          </button>
        </div>
        <div className="metronome-pulses" aria-hidden="true"
          style={{ gridTemplateColumns: pattern.unequal ? pattern.groups.map(group => `${group}fr`).join(' ')
            : `repeat(${Math.min(8, pattern.groups.length)}, minmax(0, 1fr))` }}>
          {pattern.counts.map((count, beat) => <div key={beat} className="metronome-pulse"
            data-downbeat={beat === 0 || undefined} data-active={activePulse?.beat === beat || undefined}>
            <span>{beat + 1}</span>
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
        onMeter={selectMeter} onSubdivision={setSubdivision} />
      <TapTempoPanel tapUnit={pattern.unequal ? unit : undefined} onApply={setBpm} />
    </main>
  </div>;
}
