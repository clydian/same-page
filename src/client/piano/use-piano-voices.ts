import { useCallback, useEffect, useRef, useState } from 'react';
import { loadPracticeSoundFont } from '../playback/practice-soundfont';
import { openPiano } from './piano-audio';

type Input = number | 'keyboard';
type Voice = { inputs: Set<Input>; release: (cancelled: boolean) => void };
export type PianoRow = 'lower' | 'upper';
type HeldNote = { midi: number; row: PianoRow };

function emptyRows() { return { lower: new Set<number>(), upper: new Set<number>() }; }

export function usePianoVoices() {
  const audio = useRef<ReturnType<typeof openPiano> | null>(null);
  const held = useRef(new Map<Input, HeldNote>());
  const voices = useRef(new Map<number, Voice>());
  const [pressed, setPressed] = useState(emptyRows);
  const [program, setProgram] = useState(0);
  const [audioError, setAudioError] = useState(false);
  const [loading, setLoading] = useState(false);
  const updatePressed = () => {
    const rows = emptyRows();
    for (const { row, midi } of held.current.values()) rows[row].add(midi);
    setPressed(rows);
  };

  const dispose = useCallback(() => {
    audio.current?.close();
    audio.current = null;
    held.current.clear();
    voices.current.clear();
  }, []);
  const silence = useCallback(() => {
    dispose();
    setPressed(emptyRows());
    setLoading(false);
  }, [dispose]);

  useEffect(() => {
    void loadPracticeSoundFont().catch(() => {});
    const controller = new AbortController();
    const options = { signal: controller.signal };
    window.addEventListener('blur', silence, options);
    window.addEventListener('pagehide', silence, options);
    const portrait = matchMedia('(orientation: portrait)');
    portrait.addEventListener('change', () => { if (portrait.matches) silence(); }, options);
    document.addEventListener('visibilitychange', () => { if (document.hidden) silence(); }, options);
    return () => { controller.abort(); dispose(); };
  }, [dispose, silence]);

  function end(input: Input, cancelled = false) {
    const note = held.current.get(input);
    if (!note) return;
    const { midi } = note;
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

  function press(input: Input, midi: number, row: PianoRow) {
    const note = held.current.get(input);
    if (note?.midi === midi && note.row === row) return;
    end(input, true);
    held.current.set(input, { midi, row });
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
        current = openPiano(fail, program);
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

  function reset(row?: PianoRow) {
    if (row) {
      for (const [input, note] of held.current) if (note.row === row) end(input, true);
      return;
    }
    audio.current?.silence();
    held.current.clear();
    voices.current.clear();
    updatePressed();
  }

  function selectProgram(next: number) {
    reset();
    audio.current?.setProgram(next);
    setProgram(next);
  }

  return { pressed, audioError, loading, program, selectProgram, press, release, cancel: (input: Input) => end(input, true), reset };
}
