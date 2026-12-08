import { useCallback, useEffect, useRef, useState } from 'react';
import { loadPracticeSoundFont } from '../playback/practice-soundfont';
import { openPiano } from './piano-audio';

type Input = number | 'keyboard';
type Voice = { inputs: Set<Input>; release: (cancelled: boolean) => void };

export function usePianoVoices() {
  const audio = useRef<ReturnType<typeof openPiano> | null>(null);
  const held = useRef(new Map<Input, number>());
  const voices = useRef(new Map<number, Voice>());
  const [pressed, setPressed] = useState<ReadonlySet<number>>(new Set());
  const [audioError, setAudioError] = useState(false);
  const [loading, setLoading] = useState(false);
  const updatePressed = () => setPressed(new Set(held.current.values()));

  const dispose = useCallback(() => {
    audio.current?.close();
    audio.current = null;
    held.current.clear();
    voices.current.clear();
  }, []);
  const silence = useCallback(() => {
    dispose();
    setPressed(new Set());
    setLoading(false);
  }, [dispose]);

  useEffect(() => {
    void loadPracticeSoundFont().catch(() => {});
    const controller = new AbortController();
    const options = { signal: controller.signal };
    window.addEventListener('blur', silence, options);
    window.addEventListener('pagehide', silence, options);
    document.addEventListener('visibilitychange', () => { if (document.hidden) silence(); }, options);
    return () => { controller.abort(); dispose(); };
  }, [dispose, silence]);

  function end(input: Input, cancelled = false) {
    const midi = held.current.get(input);
    if (midi === undefined) return;
    held.current.delete(input);
    const voice = voices.current.get(midi);
    if (voice) {
      voice.inputs.delete(input);
      if (!voice.inputs.size) {
        voice.release(cancelled);
        voices.current.delete(midi);
      }
    }
    updatePressed();
  }

  function press(input: Input, midi: number) {
    if (held.current.get(input) === midi) return;
    end(input, true);
    held.current.set(input, midi);
    updatePressed();
    setAudioError(false);
    let current = audio.current;
    const fail = () => {
      if (audio.current !== current) return;
      silence();
      setAudioError(true);
    };
    try {
      if (!current) {
        current = openPiano(fail);
        audio.current = current;
        setLoading(true);
        void current.ready.then(() => { if (audio.current === current) setLoading(false); }, fail);
      }
      let voice = voices.current.get(midi);
      if (!voice) {
        voice = { inputs: new Set(), release: current.play(midi) };
        voices.current.set(midi, voice);
      }
      voice.inputs.add(input);
    } catch {
      fail();
    }
  }

  function release(input: Input) {
    if (held.current.has(input)) audio.current?.resume();
    end(input);
  }

  function reset() {
    audio.current?.silence();
    held.current.clear();
    voices.current.clear();
    updatePressed();
  }

  return { pressed, audioError, loading, press, release, cancel: (input: Input) => end(input, true), reset };
}
