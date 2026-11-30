import { playbackAudioSession } from '@same-page/player/playback-audio-session';
import { ACOUSTIC_PIANO } from '@same-page/player/timbre-profile';
import { useCallback, useEffect, useRef, useState } from 'react';
import { schedulePracticeClicks } from '../playback/practice-metronome';
import { loadPracticeSoundFont } from '../playback/practice-soundfont';
import { createPracticePartAudio, scheduleChoirBacking } from '../sight-singing/choir-backing';
import type { PlaybackNote } from '../sight-singing/melody';
import { rhythmReplayEvents, rhythmReplayNotes, rhythmReplaySamples } from './replay-sound';
import { rhythmElapsed, type RhythmScore } from './scoring';

export function audioClockOrigin(context: AudioContext, startAt: number) {
  const { performanceTime, contextTime } = context.getOutputTimestamp?.() ?? {};
  return performanceTime && contextTime !== undefined
    ? performanceTime + (startAt - contextTime) * 1000
    : performance.now() + (startAt - context.currentTime) * 1000;
}

function reviewClick(context: AudioContext) {
  const samples = rhythmReplaySamples(context.sampleRate, false);
  const buffer = context.createBuffer(1, samples.length, context.sampleRate);
  buffer.getChannelData(0).set(samples);
  return buffer;
}

export function reviewPlaybackBounds(score: RhythmScore, duration: number) {
  return {
    start: Math.min(0, score.taps[0]?.time ?? 0),
    end: Math.max(duration, score.taps.at(-1)?.time ?? 0),
  };
}

type Replay = { context: AudioContext; stopClicks?: () => void; stopAnswer?: () => void; frame?: number };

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
    replay.stopAnswer?.();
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

  const toggle = async (score: RhythmScore, duration: number, part: PlaybackNote[]) => {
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
      const notes = rhythmReplayNotes(part, from);
      const [, soundFont] = await Promise.all([context.resume(), notes.length ? loadPracticeSoundFont() : null]);
      if (active.current !== replay) return;
      if (context.state !== 'running') throw new Error('rhythm_replay_unavailable');
      const current = replay;
      const answer = soundFont ? createPracticePartAudio([notes], bounds.end - from, soundFont, context.sampleRate, ACOUSTIC_PIANO) : null;
      const startAt = context.currentTime + .12;
      const origin = audioClockOrigin(context, startAt);
      replay.stopClicks = schedulePracticeClicks(context, [reviewClick(context)], startAt, rhythmReplayEvents(score, from));
      if (answer) replay.stopAnswer = scheduleChoirBacking(context, answer, startAt, context.destination, () => { stop(); onError(); });
      if (active.current !== replay) return;
      context.addEventListener('statechange', () => {
        if (active.current === current && context.state !== 'running') { stop(); onError(); }
      });
      const frame = (now: number) => {
        if (active.current !== current) return;
        const elapsed = Math.max(0, rhythmElapsed(now, origin));
        setTime(Math.min(bounds.end, from + elapsed));
        if (from + elapsed >= bounds.end + .02) stop(true);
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
