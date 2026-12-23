import { recordAction } from "../performance/experience";
import { useCallback, useEffect, useRef, useState } from 'react';
import { RhythmAudioRun } from '../rhythm-practice/audio-run';
import { playMetronome } from './metronome-audio';
import type { Pulse } from './pattern';

export function useMetronomeAudio(bpm: number, pulses: readonly Pulse[]) {
  const [running, setRunning] = useState(false);
  const [pulse, setPulse] = useState<Pulse | null>(null);
  const [audioError, setAudioError] = useState(false);
  const latest = useRef({ bpm, pulses });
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
    latest.current = { bpm, pulses };
    configure.current?.(latest.current);
  }, [bpm, pulses]);

  async function toggle() {
    if (audio.current) { stop(); return; }
    const started = performance.now();
    setAudioError(false);
    const interrupted = () => { stop(); setAudioError(true); };
    let run: RhythmAudioRun | undefined;
    try {
      run = new RhythmAudioRun(interrupted);
      audio.current = run;
      setRunning(true);
      const current = run;
      await current.prepare(async () => undefined, () => {
        let first = true;
        configure.current = playMetronome(current, latest.current, pulse => {
          if (pulse && first) {
            first = false;
            recordAction("metronome-first-pulse", started);
          }
          setPulse(pulse);
        });
      });
    } catch {
      if (!run || audio.current === run) interrupted();
    }
  }

  return { running, pulse, audioError, toggle, stop };
}
