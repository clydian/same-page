import { MicrophoneFailure, type MicrophoneError } from '../playback/microphone';
import { playbackAudioSession } from '@same-page/player/playback-audio-session';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PitchMode } from '../sight-singing/live-pitch';
import type { PitchFrame } from '../sight-singing/pitch-feedback';
import { firstFrameAt } from '../sight-singing/pitch-trace';
import { createPitchViewport } from '../sight-singing/pitch-viewport';
import { openPitchInput, type PitchInputChunk } from './pitch-input';

export const monitorSeconds = 6;
const empty: PitchFrame = { time: 0, midi: null };

function visibleFrames(frames: PitchFrame[], time: number) {
  return frames.slice(firstFrameAt(frames, time - monitorSeconds), firstFrameAt(frames, time + 1e-7));
}

// The host decides when to start. Only the standalone monitor consumes PCM
// for recordings and spectra. Both views follow the same live frame history.
export function usePitchMonitor(semitones: number, options?: {
  onChunk: (chunk: PitchInputChunk, held: boolean) => void;
  onStop: () => void;
}) {
  const [session] = useState(() => playbackAudioSession());
  const [status, setStatus] = useState<'idle' | 'starting' | 'live'>('idle');
  const [resumeListening, setResumeListening] = useState<() => void>();
  const [error, setError] = useState<MicrophoneError | 'inputStalled'>();
  const [view, setView] = useState({ frames: [] as PitchFrame[], current: empty, center: 60 });
  const [held, setHeld] = useState(false);
  const [mode, setMode] = useState<PitchMode>('clear');
  const liveMode = useRef<PitchMode>('clear');
  const capture = useRef<AbortController | null>(null);
  const live = useRef({ frames: [] as PitchFrame[], current: empty });
  const center = useRef(60);
  const [follow] = useState(createPitchViewport);
  const [motion] = useState(() => matchMedia('(prefers-reduced-motion: reduce)'));
  const hold = useRef(false);
  const pendingPaint = useRef(0);

  const draw = useCallback((frames: PitchFrame[], current: PitchFrame, now: number) => {
    center.current = follow.step({ center: center.current, span: semitones, frames,
      through: current.time, now, reducedMotion: motion.matches });
    setView({ frames, current, center: center.current });
  }, [follow, motion, semitones]);

  function showLive(now = performance.now()) {
    const { frames, current } = live.current;
    draw(visibleFrames(frames, current.time), current, now);
  }

  const showPlayback = useCallback((source: PitchFrame[], time: number, now: number) => {
    const frames = visibleFrames(source, time);
    draw(frames, { time, midi: frames.at(-1)?.midi ?? null }, now);
  }, [draw]);

  const dispose = useCallback(() => {
    capture.current?.abort();
    capture.current = null;
    cancelAnimationFrame(pendingPaint.current);
    pendingPaint.current = 0;
    session.release();
  }, [session]);
  useEffect(() => dispose, [dispose]);

  function stopListening() {
    options?.onStop();
    dispose();
    setResumeListening(undefined);
    setStatus('idle');
  }

  function resetHold() {
    hold.current = false;
    setHeld(false);
    follow.reset();
  }

  async function start(onReady?: () => void) {
    if (capture.current) return;
    const controller = new AbortController();
    capture.current = controller;
    resetHold();
    live.current = { frames: [], current: empty };
    setView({ ...live.current, center: center.current });
    setError(undefined);
    setStatus('starting');
    session.request('play-and-record');
    // Watch delivery, not loudness or pitch. A muted room still produces PCM.
    // Give a returning tab a full interval to resume before offering a restart.
    let received = false;
    let lastChunk = 0;
    let timer: number | undefined;
    const timeout = 3000;
    const interrupted = () => {
      if (controller.signal.aborted) return;
      stopListening();
      setError('inputStalled');
    };
    const check = () => {
      const remaining = timeout - (performance.now() - lastChunk);
      if (remaining > 0) timer = window.setTimeout(check, remaining);
      else interrupted();
    };
    const arm = () => {
      window.clearTimeout(timer);
      if (document.hidden || controller.signal.aborted) return;
      lastChunk = performance.now();
      timer = window.setTimeout(check, timeout);
    };
    controller.signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
    try {
      await openPitchInput(controller.signal, chunk => {
        lastChunk = performance.now();
        if (!received) {
          received = true;
          setStatus('live');
          onReady?.();
        }
        live.current = chunk.pitch[liveMode.current];
        options?.onChunk(chunk, hold.current);
        if (!hold.current && !pendingPaint.current) pendingPaint.current = requestAnimationFrame(now => {
          pendingPaint.current = 0;
          if (!hold.current) showLive(now);
        });
      }, interrupted, resume => setResumeListening(() => () => {
        resume();
        arm();
      }));
      if (controller.signal.aborted) return;
      setResumeListening(undefined);
      document.addEventListener('visibilitychange', arm, { signal: controller.signal });
      arm();
    } catch (reason) {
      if (controller.signal.aborted) return;
      stopListening();
      setError(reason instanceof MicrophoneFailure ? reason.reason : 'audioFailure');
    }
  }

  function toggleHold() {
    hold.current = !hold.current;
    follow.reset();
    setHeld(hold.current);
    if (!hold.current) showLive();
  }

  function changeMode(next: PitchMode) {
    follow.reset();
    liveMode.current = next;
    setMode(next);
  }

  return { status, start, stopListening, resumeListening, view, error, setError, session,
    mode, changeMode, held, toggleHold, resetHold, showPlayback };
}
