import { ACOUSTIC_PIANO } from '@same-page/player/timbre-profile';
import { useCallback, useEffect, useRef, useState } from 'react';
import { loadPracticeSoundFont } from '../playback/practice-soundfont';
import { createPracticePartAudio, scheduleChoirBacking } from '../sight-singing/choir-backing';
import type { PlaybackNote } from '../sight-singing/melody';
import { RhythmAudioRun } from './audio-run';
import { rhythmReplayEvents, rhythmReplayNotes, rhythmReplaySamples, scheduleRhythmReplayTaps } from './replay-sound';
import { rhythmElapsed, type RhythmScore } from './scoring';

export function rhythmClickBuffer(context: AudioContext) {
  const samples = rhythmReplaySamples(context.sampleRate);
  const buffer = context.createBuffer(1, samples.length, context.sampleRate);
  buffer.getChannelData(0).set(samples);
  return buffer;
}

function reviewPlaybackBounds(score: RhythmScore, duration: number) {
  return {
    start: Math.min(0, score.taps[0]?.time ?? 0),
    end: Math.max(duration, score.taps.at(-1)?.time ?? 0),
  };
}

export type RhythmReviewMix = { taps: number; answer: number };

export function useRhythmReplay({ taps, answer }: RhythmReviewMix, onError: () => void) {
  const active = useRef<RhythmAudioRun>(null);
  const outputs = useRef<{ taps: GainNode; answer: GainNode }>(null);
  const [time, setTime] = useState<number | null>(null);
  const [ended, setEnded] = useState(false);
  const [playing, setPlaying] = useState(false);
  const dispose = useCallback(() => {
    const replay = active.current;
    active.current = null;
    outputs.current = null;
    replay?.close();
  }, []);
  const stop = useCallback((reset = false) => {
    dispose();
    setPlaying(false);
    if (reset) { setTime(null); setEnded(false); }
  }, [dispose]);

  useEffect(() => {
    const hide = () => { if (document.visibilityState === 'hidden') stop(); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); dispose(); };
  }, [dispose, stop]);
  useEffect(() => {
    const current = outputs.current;
    if (!current) return;
    const now = current.taps.context.currentTime;
    current.taps.gain.setTargetAtTime(taps, now, .01);
    current.answer.gain.setTargetAtTime(answer, now, .01);
  }, [taps, answer]);

  const play = async (score: RhythmScore, duration: number, part: PlaybackNote[], restart: boolean, range?: { start: number; end: number }) => {
    dispose();
    const bounds = reviewPlaybackBounds(score, duration);
    if (range) {
      bounds.start = Math.min(range.start, score.taps[0]?.time ?? range.start);
      bounds.end = Math.max(range.end, (score.taps.at(-1)?.time ?? -Infinity) + .02);
    }
    const from = restart || ended || time === null || time >= bounds.end ? bounds.start : time;
    setEnded(false);
    let replay: RhythmAudioRun | undefined;
    const interrupt = () => { stop(); onError(); };
    try {
      const audio = replay = active.current = new RhythmAudioRun(interrupt);
      const { context } = audio;
      const tapGain = context.createGain(), answerGain = context.createGain();
      tapGain.gain.value = taps;
      answerGain.gain.value = answer;
      tapGain.connect(context.destination);
      answerGain.connect(context.destination);
      outputs.current = { taps: tapGain, answer: answerGain };
      setTime(from);
      setPlaying(true);
      const notes = rhythmReplayNotes(part, from);
      await audio.prepare(async () => notes.length ? loadPracticeSoundFont() : null, soundFont => {
        const answer = soundFont ? createPracticePartAudio([notes], bounds.end - from, soundFont, context.sampleRate, ACOUSTIC_PIANO) : null;
        const startAt = context.currentTime + .12;
        const origin = audio.clockOrigin(startAt);
        audio.own(scheduleRhythmReplayTaps(context, rhythmClickBuffer(context), startAt, rhythmReplayEvents(score, from), tapGain));
        if (answer) audio.own(scheduleChoirBacking(context, answer, startAt, answerGain, audio.interrupt));
        audio.animate(now => {
          const elapsed = Math.max(0, rhythmElapsed(now, origin));
          setTime(Math.min(bounds.end, from + elapsed));
          if (from + elapsed >= bounds.end + .02) { stop(); setEnded(true); setTime(null); }
        });
      });
    } catch {
      if (replay) replay.interrupt();
      else interrupt();
    }
  };

  return { time, playing, ended, stop, play };
}
