import { playbackAudioSession } from '@same-page/player/playback-audio-session';
import { Drum } from 'lucide-react';
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { useAppLocale, useMessages } from '../../i18n';
import { rhythmLatencyLimit } from '../../shared/rhythm-results';
import { PracticeHelp } from '../playback/practice-setting';
import { LatencyStepper } from '../sight-singing/challenge-latency-setting';
import { calibrationBeatMs, calibrationGoal, estimateCalibration, matchCalibrationTap, type CalibrationRun } from './calibration';
import { audioClockOrigin } from './replay';
import { rhythmReplaySamples } from './replay-sound';
import { rhythmElapsed } from './scoring';

type Measurement = {
  context: AudioContext; source?: AudioBufferSourceNode; origin: number;
  taps?: CalibrationRun; expiry?: number;
};
type Calibration = { kind: 'idle' | 'failed' } | { kind: 'active'; progress: number } |
  { kind: 'estimate'; estimate: ReturnType<typeof estimateCalibration> };
const idle: Calibration = { kind: 'idle' };

export type RhythmLatencyPanel = { cancel: () => void; interrupt: () => void };
export function RhythmLatencyControls({ value, onChange, onDone, onStart, children, ref }: {
  value: number; onChange: (value: number) => void; onDone?: () => void; onStart?: () => void; children?: ReactNode; ref?: Ref<RhythmLatencyPanel>;
}) {
  const t = useMessages('practice');
  const { locale } = useAppLocale();
  const title = t('rhythm.latencyTitle');
  const calibrationTitle = t('rhythm.calibration.start');
  const [state, setState] = useState<Calibration>(idle);
  const [audioSession] = useState(() => playbackAudioSession());
  const current = useRef<Measurement>(null);
  const pad = useRef<HTMLButtonElement>(null), startButton = useRef<HTMLButtonElement>(null), result = useRef<HTMLParagraphElement>(null);
  const flash = useRef<HTMLSpanElement>(null), pulse = useRef<Animation>(null);
  const focusReturn = useRef(false);
  const stop = useCallback(() => {
    const run = current.current;
    if (!run) return;
    current.current = null;
    window.clearTimeout(run.expiry);
    pulse.current?.cancel();
    if (run.context.state !== 'closed') {
      run.source?.stop();
      void run.context.close().catch(() => undefined);
    }
    audioSession.release();
  }, [audioSession]);
  const cancel = useCallback(() => { stop(); setState(idle); }, [stop]);
  useImperativeHandle(ref, () => ({ cancel, interrupt: () => { if (current.current) cancel(); } }), [cancel]);
  useEffect(() => {
    const hide = () => { if (document.visibilityState === 'hidden' && current.current) cancel(); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); stop(); };
  }, [cancel, stop]);
  useEffect(() => {
    if (state.kind === 'active') pad.current?.focus();
    if (state.kind === 'estimate') result.current?.focus();
    if (state.kind === 'idle' && focusReturn.current) {
      startButton.current?.focus();
      focusReturn.current = false;
    }
  }, [state.kind]);

  const measure = async () => {
    if (current.current) return;
    onStart?.();
    let run: Measurement | undefined;
    try {
      audioSession.request();
      const context = new AudioContext();
      run = { context, origin: NaN };
      current.current = run;
      setState({ kind: 'active', progress: 0 });
      await context.resume();
      if (current.current !== run) return;
      if (context.state !== 'running') throw new Error('calibration_audio_unavailable');
      const rate = 48000;
      const loop = context.createBuffer(1, rate * calibrationBeatMs / 1000, rate);
      loop.getChannelData(0).set(rhythmReplaySamples(rate, true));
      const click = context.createBufferSource();
      click.buffer = loop;
      click.loop = true;
      click.connect(context.destination);
      const start = context.currentTime + .05;
      run.origin = audioClockOrigin(context, start);
      click.start(start);
      run.source = click;
      context.addEventListener('statechange', () => {
        if (current.current === run && context.state !== 'running') { stop(); setState({ kind: 'failed' }); }
      });
    } catch {
      if (run && current.current !== run) return;
      stop();
      audioSession.release();
      setState({ kind: 'failed' });
    }
  };

  const tap = (stamp: number) => {
    const run = current.current;
    if (!run || !Number.isFinite(run.origin)) return;
    pulse.current?.cancel();
    pulse.current = flash.current?.animate([{ opacity: .64 }, { opacity: 0 }], { duration: 145, easing: 'ease-out' }) ?? null;
    const next = matchCalibrationTap(run.taps, rhythmElapsed(stamp, run.origin) * 1000);
    if (!next) return;
    run.taps = next;
    const progress = next.offsets.length;
    if (progress === calibrationGoal) {
      const estimate = estimateCalibration(next.offsets);
      stop();
      setState({ kind: 'estimate', estimate });
      return;
    }
    setState({ kind: 'active', progress });
    window.clearTimeout(run.expiry);
    const expires = run.origin + (next.beat + 1.5) * calibrationBeatMs;
    run.expiry = window.setTimeout(() => {
      if (current.current === run) setState({ kind: 'active', progress: 0 });
    }, Math.max(0, expires - performance.now()));
  };

  const direction = value === 0 ? t('sight.latency.zero') :
    t(value > 0 ? 'rhythm.latencyEarlier' : 'rhythm.latencyLater', { ms: Math.abs(value) });
  const estimate = state.kind === 'estimate' ? state.estimate : undefined;
  const canApply = estimate?.stable && !estimate.outOfRange;
  const resetPanel = () => { focusReturn.current = true; cancel(); };
  return <div className="challenge-latency-controls rhythm-latency-controls" data-show-direction="true">
    {state.kind === 'active' ? <div className="rhythm-calibration">
      <p>{t('rhythm.calibration.prompt')}</p>
      <div className="rhythm-calibration-progress">
        <progress aria-label={calibrationTitle} max={calibrationGoal} value={state.progress} />
        <span aria-hidden="true">{state.progress}/{calibrationGoal}</span>
      </div>
      <button ref={pad} type="button" className="primary-button rhythm-pad rhythm-calibration-pad"
        onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary) return;
          event.preventDefault();
          event.currentTarget.focus();
          tap(event.timeStamp);
        }}
        onKeyDown={event => {
          if (event.code !== 'Space' && event.key !== ' ' || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!event.repeat) tap(event.timeStamp);
        }}
        onClick={event => {
          const pointer = typeof PointerEvent !== 'undefined' && event.nativeEvent instanceof PointerEvent && event.nativeEvent.pointerType;
          if (!event.detail && !pointer) tap(event.timeStamp);
        }}>
        <span ref={flash} className="rhythm-tap-flash" aria-hidden="true" />
        <Drum size={20} aria-hidden="true" />{t('rhythm.tap')} <kbd>{t('rhythm.space')}</kbd>
      </button>
      <div className="challenge-latency-actions"><button type="button" className="secondary-button" onClick={resetPanel}>{t('cancel')}</button></div>
    </div> : <>
      <LatencyStepper value={value} onChange={next => { setState(idle); onChange(next); }} limit={rhythmLatencyLimit}
        label={title} direction={direction} showDirection />
      {estimate && <div className="rhythm-calibration">
        <p ref={result} tabIndex={-1}><strong>{t('rhythm.calibration.measured', {
          ms: new Intl.NumberFormat(locale, { signDisplay: 'exceptZero' }).format(estimate.ms),
        })}</strong></p>
        <p>{t('rhythm.calibration.spread', { within: estimate.within, ms: estimate.radius })}</p>
        {estimate.outOfRange && <small>{t('rhythm.calibration.outOfRange', { ms: rhythmLatencyLimit })}</small>}
        {!estimate.stable && <small>{t('rhythm.calibration.unstable')}</small>}
      </div>}
      {state.kind === 'failed' && <small role="status">{t('rhythm.calibration.audioFailed')}</small>}
      <div className="challenge-latency-actions">
        {estimate && <button type="button" className="primary-button rhythm-calibration-apply" disabled={!canApply} onClick={() => {
          if (!canApply) return;
          onChange(estimate.ms);
          resetPanel();
        }}>{t('rhythm.calibration.apply')}</button>}
        <button ref={startButton} type="button" className="secondary-button" onClick={() => void measure()}>
          {estimate || state.kind === 'failed' ? t('rhythm.calibration.retry') : calibrationTitle}
        </button>
        <PracticeHelp title={title}>{t('rhythm.latencyHelp')}</PracticeHelp>
        <button type="button" className="secondary-button challenge-latency-reset" disabled={value === 0}
          onClick={() => { onChange(0); setState(idle); }}>{t('sight.latency.reset')}</button>
        {onDone && <button type="button" className="secondary-button" onClick={onDone}>{t('sight.latency.done')}</button>}
      </div>
      {children}
    </>}
  </div>;
}
