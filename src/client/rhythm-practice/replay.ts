import { playbackAudioSession } from '@same-page/player/playback-audio-session';
import { useCallback, useEffect, useRef, useState } from 'react';
import { schedulePracticeClicks } from '../playback/practice-metronome';
import type { PracticeClick } from '../playback/practice-metronome';
import { rhythmElapsed, type RhythmScore } from './scoring';

export function audioClockOrigin(context: AudioContext, startAt: number) {
  const { performanceTime, contextTime } = context.getOutputTimestamp?.() ?? {};
  return performanceTime && contextTime !== undefined
    ? performanceTime + (startAt - contextTime) * 1000
    : performance.now() + (startAt - context.currentTime) * 1000;
}

function reviewClick(context: AudioContext, reference: boolean) {
  const rate = context.sampleRate;
  const buffer = context.createBuffer(1, Math.round(rate * .075), rate), samples = buffer.getChannelData(0);
  for (let index = 0; index < samples.length; index++) {
    const time = index / rate, attack = Math.min(1, time / .0015);
    samples[index] = .35 * attack * Math.exp(-time * (reference ? 58 : 87)) *
      (Math.sin(2 * Math.PI * (reference ? 1080 : 290) * time) + .18 * Math.sin(2 * Math.PI * (reference ? 1590 : 730) * time));
  }
  return buffer;
}

export function reviewPlaybackBounds(score: RhythmScore, duration: number) {
  return {
    start: Math.min(0, score.taps[0]?.time ?? 0),
    end: Math.max(duration, score.taps.at(-1)?.time ?? 0),
  };
}

type Replay = { context: AudioContext; stopClicks?: () => void; frame?: number };

export function useRhythmReplay(onError: () => void) {
  const active = useRef<Replay>(null);
  const [audioSession] = useState(() => playbackAudioSession());
  const [time, setTime] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const dispose = useCallback(() => {
    const replay = active.current;
    active.current = null;
    if (!replay) return;
    replay.stopClicks?.();
    if (replay.frame !== undefined) cancelAnimationFrame(replay.frame);
    if (replay.context.state !== 'closed') void replay.context.close().catch(() => undefined);
    audioSession.release();
  }, [audioSession]);
  const stop = useCallback((reset = false) => {
    dispose();
    setPlaying(false);
    if (reset) setTime(null);
  }, [dispose]);

  useEffect(() => {
    const hide = () => { if (document.visibilityState === 'hidden') stop(); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); dispose(); };
  }, [dispose, stop]);

  const toggle = async (score: RhythmScore, duration: number) => {
    if (active.current) { stop(); return; }
    const bounds = reviewPlaybackBounds(score, duration);
    const from = time === null || time >= bounds.end ? bounds.start : time;
    let replay: Replay | undefined;
    try {
      audioSession.request();
      const context = new AudioContext();
      replay = { context };
      active.current = replay;
      setTime(from);
      setPlaying(true);
      await context.resume();
      if (active.current !== replay) return;
      if (context.state !== 'running') throw new Error('rhythm_replay_unavailable');
      const current = replay;
      const clicks: PracticeClick[] = [
        ...score.targets.map(({ time }) => ({ time, accent: 0 as const })),
        ...score.taps.map(({ time }) => ({ time, accent: 1 as const })),
      ];
      const buffers = [reviewClick(context, true), reviewClick(context, false)];
      const startAt = context.currentTime + .09;
      const origin = audioClockOrigin(context, startAt);
      replay.stopClicks = schedulePracticeClicks(context, buffers, startAt, clicks
        .filter(click => click.time >= from).sort((a, b) => a.time - b.time).map(click => ({ ...click, time: click.time - from })));
      context.addEventListener('statechange', () => {
        if (active.current === current && context.state !== 'running') { stop(); onError(); }
      });
      const frame = (now: number) => {
        if (active.current !== current) return;
        const elapsed = Math.max(0, rhythmElapsed(now, origin));
        setTime(Math.min(bounds.end, from + elapsed));
        if (from + elapsed >= bounds.end + .085) stop();
        else current.frame = requestAnimationFrame(frame);
      };
      replay.frame = requestAnimationFrame(frame);
    } catch {
      if (replay && active.current !== replay) return;
      stop();
      audioSession.release();
      onError();
    }
  };

  return { time, playing, stop, toggle };
}
