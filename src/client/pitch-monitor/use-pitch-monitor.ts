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
  const [error, setError] = useState<'microphoneDenied' | 'microphoneUnavailable' | 'audioFailure'>();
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
    try {
      await openPitchInput(controller.signal, chunk => {
        live.current = chunk.pitch[liveMode.current];
        options?.onChunk(chunk, hold.current);
        if (!hold.current && !pendingPaint.current) pendingPaint.current = requestAnimationFrame(now => {
          pendingPaint.current = 0;
          if (!hold.current) showLive(now);
        });
      }, () => {
        if (controller.signal.aborted) return;
        stopListening();
        setError('audioFailure');
      }, resume => setResumeListening(() => resume));
      if (controller.signal.aborted) return;
      setResumeListening(undefined);
      setStatus('live');
      onReady?.();
    } catch (reason) {
      if (controller.signal.aborted) return;
      stopListening();
      const name = reason instanceof DOMException ? reason.name : '';
      setError(name === 'NotAllowedError' || name === 'SecurityError' ? 'microphoneDenied'
        : name === 'NotFoundError' || name === 'NotSupportedError' ? 'microphoneUnavailable' : 'audioFailure');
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
