import { MicrophoneNotice } from '../playback/microphone-notice';
import { ChevronDown, Circle, Play, Square } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useMessages } from '../../i18n';
import { useAppearance } from '../appearance/appearance-context';
import { LoadingStatus } from '../components/loading-status';
import { pcm16, waveFile } from '../playback/pcm-audio';
import { holdUpdate } from '../updates/update-safety';
import type { PitchMode } from '../sight-singing/live-pitch';
import type { PitchFrame } from '../sight-singing/pitch-feedback';
import { firstFrameAt } from '../sight-singing/pitch-trace';
import { pitchClass } from '../sight-singing/staff-pitch';
import { monitorSeconds as seconds, usePitchMonitor } from './use-pitch-monitor';
import { customMonitorColors, useMonitorAppearance, type MonitorAppearance } from './pitch-monitor-appearance';
import { BeatGridSettings, MonitorAppearanceSettings } from './pitch-monitor-settings';
import { PitchMonitorShell } from './pitch-monitor-shell';
import { PitchMonitorNote, PitchMonitorPlot } from './pitch-monitor-plot';
import { createPitchSpectrum, type PitchSpectrum, type SpectrumRecording } from './pitch-spectrum';

const semitones = 24, recordLimit = 180;
const majorKeys = ['C♭', 'G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯'];
const minorKeys = ['A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯', 'G♯', 'D♯', 'A♯'];
type Take = SpectrumRecording & { url: string; frames: PitchFrame[]; mode: PitchMode };
type Recording = { mode: PitchMode; frames: PitchFrame[]; pcm: ArrayBuffer[]; length: number; rate: number; startTime: number; source?: PitchFrame[]; release: () => void };

function appendRecordedFrames(take: Recording, frames: PitchFrame[], through: number) {
  const previous = take.frames.at(-1);
  const from = take.startTime + (previous ? previous.time + 1e-7 : 0);
  for (let i = firstFrameAt(frames, from); i < frames.length && frames[i].time <= through; i++) {
    const { time, midi } = frames[i];
    take.frames.push({ time: time - take.startTime, midi });
  }
}

export default function PitchMonitorPage() {
  const t = useMessages('practice');
  const [appearance, setAppearance] = useMonitorAppearance();
  const { dark: appDark } = useAppearance();
  const theme = appearance.mode === 'dark' || appearance.mode === 'light' ? appearance.mode : undefined;
  const customColors = customMonitorColors(appearance);
  const dark = theme ? theme === 'dark' : customColors?.dark ?? appDark;
  const [key, setKey] = useState(7);
  const [bpm, setBpm] = useState(120);
  const [showBeats, setShowBeats] = useState(false);
  const [recording, setRecording] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [take, setTake] = useState<Take>();
  const activeTake = useRef<Recording | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const takeUrl = useRef<string | null>(null);
  const audition = useRef<{ resumeListening: boolean } | null>(null);
  const spectrumOn = useRef(appearance.showSpectrum);
  const spectrum = useRef<PitchSpectrum | null>(null);

  const resetSpectrum = () => {
    spectrum.current?.dispose();
    spectrum.current = null;
  };
  const changeAppearance = (next: MonitorAppearance) => {
    spectrumOn.current = next.showSpectrum;
    if (!next.showSpectrum) resetSpectrum();
    setAppearance(next);
  };

  useEffect(() => () => {
    const pending = activeTake.current;
    activeTake.current = null;
    pending?.release();
    audition.current = null;
    spectrum.current?.dispose();
    if (takeUrl.current) URL.revokeObjectURL(takeUrl.current);
  }, []);

  const stopRecording = () => {
    const pending = activeTake.current;
    if (!pending) return;
    activeTake.current = null;
    pending.release();
    setRecording(false);
    if (!pending.length) return;
    if (pending.source) appendRecordedFrames(pending, pending.source, pending.startTime + pending.length / pending.rate);
    if (takeUrl.current) URL.revokeObjectURL(takeUrl.current);
    const blob = waveFile(pending.pcm, pending.length, pending.rate);
    const url = URL.createObjectURL(blob);
    takeUrl.current = url;
    setTake({ url, blob, length: pending.length, rate: pending.rate, frames: pending.frames, mode: pending.mode });
  };
  const { session, status, resumeListening, error, setError, mode, changeMode, view, held, toggleHold,
    start, stopListening, resetHold, showPlayback } = usePitchMonitor(semitones, {
    onStop() { stopRecording(); resetSpectrum(); },
    onChunk({ pitch, samples, rate, startTime }, frozen) {
      const pending = activeTake.current;
      if (pending) {
        const { frames: source, finalTime } = pitch[pending.mode];
        if (!pending.length) {
          pending.startTime = startTime;
          pending.source = source;
        }
        pending.pcm.push(pcm16(samples));
        pending.length += samples.length;
        pending.rate = rate;
        appendRecordedFrames(pending, source, finalTime);
        if (pending.length >= recordLimit * rate) stopRecording();
      }
      if (spectrumOn.current && !frozen) {
        spectrum.current ??= createPitchSpectrum(rate, seconds);
        spectrum.current.append(samples, Math.round(startTime * rate));
      }
    },
  });
  const record = () => {
    if (activeTake.current) return;
    setError(undefined);
    activeTake.current = { mode, frames: [], pcm: [], length: 0, rate: 0, startTime: 0, release: holdUpdate() };
    setRecording(true);
  };
  const startListeningOnEntry = useEffectEvent(() => { resetSpectrum(); void start(); });
  useEffect(() => {
    // Back from a same-tab guide can recreate this document. Wait for a
    // deliberate start even if permission changed while the guide was open.
    const entry = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (entry?.type === 'back_forward' && new URL(entry.name).pathname === location.pathname) return;
    // Avoid requesting the microphone during a discarded StrictMode effect.
    let mounted = true;
    queueMicrotask(() => { if (mounted) startListeningOnEntry(); });
    return () => { mounted = false; };
  }, []);
  useEffect(() => {
    if (!playing || !take) return;
    let id = 0;
    const draw = (now: number) => {
      const player = audio.current;
      if (!player || player.paused) return;
      showPlayback(take.frames, player.currentTime, now);
      if (spectrumOn.current) {
        spectrum.current ??= createPitchSpectrum(take.rate, seconds);
        spectrum.current.atPlayback(take, player.currentTime);
      }
      id = requestAnimationFrame(draw);
    };
    id = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(id);
  }, [showPlayback, playing, take]);

  const finishPlayback = () => {
    if (!audition.current) return;
    const { resumeListening } = audition.current;
    audition.current = null;
    setPlaying(false);
    session.release();
    resetSpectrum();
    if (resumeListening) void start();
  };
  const togglePlay = () => {
    const player = audio.current;
    if (!player) return;
    if (audition.current) { player.pause(); finishPlayback(); return; }
    const playback = { resumeListening: status === 'live' };
    if (playback.resumeListening) stopListening();
    resetHold();
    session.request();
    player.currentTime = 0;
    audition.current = playback;
    setPlaying(true);
    void player.play().catch(() => {
      if (audition.current !== playback) return;
      finishPlayback();
      setError('audioFailure');
    });
  };
  const signature = key % 15 - 7;
  const minor = key >= 15;
  const tonic = pitchClass(signature * 7 + (minor ? 9 : 0));
  const keyName = t(minor ? 'pitchMonitor.minorKey' : 'pitchMonitor.majorKey', { note: (minor ? minorKeys : majorKeys)[key % 15] });
  const plotLabel = t(appearance.showSpectrum
    ? appearance.showPitchLine ? 'pitchMonitor.combinedGraph' : 'pitchMonitor.spectrumGraph' : 'pitchMonitor.graph');
  return <PitchMonitorShell theme={theme ?? (appDark ? 'dark' : 'light')} colors={customColors?.style}>
    <PitchMonitorPlot frames={view.frames} right={view.current.time} center={view.center}
      seconds={seconds} semitones={semitones} signature={signature} tonic={tonic} beatBpm={showBeats ? bpm : undefined} label={plotLabel}
      showPitchLine={appearance.showPitchLine} spectrum={appearance.showSpectrum ? spectrum : undefined} dark={dark} />
    <div className="pitch-monitor-top">
      <label className="pitch-monitor-action pitch-monitor-key">
        <span aria-hidden="true">{keyName}</span>
        <ChevronDown size={12} aria-hidden="true" />
        <select aria-label={t('pitchMonitor.key')} value={key} onChange={event => setKey(Number(event.target.value))}>
          {[majorKeys, minorKeys].map((keys, mode) => <optgroup key={mode} label={t(mode ? 'pitchMonitor.minor' : 'pitchMonitor.major')}>
            {keys.map((name, index) => <option key={name} value={index + mode * 15}>
              {t(mode ? 'pitchMonitor.minorKey' : 'pitchMonitor.majorKey', { note: name })}
            </option>)}
          </optgroup>)}
        </select>
      </label>
      {appearance.showPitchLine && (status === 'live' || held || playing) && <PitchMonitorNote midi={view.current.midi} />}
      <button type="button" className="pitch-monitor-action pitch-monitor-hold" aria-pressed={held}
        disabled={status !== 'live'} onClick={toggleHold}>{t('pitchMonitor.hold')}</button>
    </div>
    {!playing && (status !== 'live' || error) && <div className="pitch-monitor-message">
      {error && <MicrophoneNotice error={error} />}
      {resumeListening || status === 'idle'
        ? <button className="secondary-button" type="button"
            onClick={resumeListening ?? (() => { resetSpectrum(); void start(); })}>{t(error === 'inputStalled' ? 'pitchMonitor.restart' : error ? 'retry' : 'pitchMonitor.listen')}</button>
        : status === 'starting' && <LoadingStatus>{t('pitchMonitor.connecting')}</LoadingStatus>}
    </div>}
    <div className="pitch-monitor-controls">
      <BeatGridSettings theme={theme} bpm={bpm} showBeats={showBeats} setBpm={setBpm} setShowBeats={setShowBeats} />
      <div className="pitch-monitor-transport">
        <button className="pitch-monitor-action pitch-monitor-icon pitch-monitor-record" type="button"
          aria-label={t(recording ? 'sight.stop' : 'pitchMonitor.record')}
          disabled={status === 'starting' || playing} onClick={() => {
            if (recording) stopRecording();
            else if (status === 'live') record();
            else { resetSpectrum(); void start(record); }
          }}>
          {recording ? <Square size={15} aria-hidden="true" /> : <Circle size={17} aria-hidden="true" />}
        </button>
        {take && !recording && <button className="pitch-monitor-action pitch-monitor-icon" type="button"
          aria-label={t(playing ? 'sight.stop' : 'pitchMonitor.play')} disabled={status === 'starting'} onClick={togglePlay}>
          {playing ? <Square size={17} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}
        </button>}
      </div>
      <MonitorAppearanceSettings value={appearance} onChange={changeAppearance} theme={theme}
        pitchMode={playing && take ? take.mode : mode} pitchModeDisabled={recording || playing || held}
        onPitchModeChange={changeMode} />
    </div>
    {take && <audio ref={audio} src={take.url} onPause={finishPlayback} onEnded={finishPlayback} />}
  </PitchMonitorShell>;
}
