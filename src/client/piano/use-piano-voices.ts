import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { loadPracticeSoundFont } from '../playback/practice-soundfont';
import { openPiano } from './piano-audio';

type Input = number | 'keyboard';
export type PianoRow = 'lower' | 'upper';
type HeldNote = { midi: number; row: PianoRow };

function emptyRows() { return { lower: new Set<number>(), upper: new Set<number>() }; }

export function usePianoVoices(exclusiveRef?: RefObject<(() => void) | null>) {
  const audio = useRef<ReturnType<typeof openPiano> | null>(null);
  const held = useRef(new Map<Input, HeldNote>());
  const releaseByMidi = useRef(new Map<number, (cancelled: boolean) => void>());
  const [pressed, setPressed] = useState(emptyRows);
  const [program, setProgram] = useState(0);
  const [audioError, setAudioError] = useState(false);
  const [loading, setLoading] = useState(false);
  function pressedRows() {
    const rows = emptyRows();
    for (const { row, midi } of held.current.values()) rows[row].add(midi);
    return rows;
  }

  const dispose = useCallback(() => {
    audio.current?.close();
    audio.current = null;
    held.current.clear();
    releaseByMidi.current.clear();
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
    document.addEventListener('visibilitychange', () => { if (document.hidden) silence(); }, options);
    return () => {
      if (exclusiveRef?.current === silence) exclusiveRef.current = null;
      controller.abort();
      dispose();
    };
  }, [dispose, silence, exclusiveRef]);

  function end(input: Input, cancelled = false) {
    const note = held.current.get(input);
    if (!note) return;
    const { midi } = note;
    held.current.delete(input);
    const rows = pressedRows();
    if (!rows.lower.has(midi) && !rows.upper.has(midi)) {
      releaseByMidi.current.get(midi)?.(cancelled);
      releaseByMidi.current.delete(midi);
    }
    setPressed(rows);
  }

  function press(input: Input, midi: number, row: PianoRow) {
    if (exclusiveRef && exclusiveRef.current !== silence) {
      exclusiveRef.current?.();
      exclusiveRef.current = silence;
    }
    const note = held.current.get(input);
    if (note?.midi === midi && note.row === row) return;
    end(input, true);
    held.current.set(input, { midi, row });
    setPressed(pressedRows());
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
      if (!releaseByMidi.current.has(midi)) {
        releaseByMidi.current.set(midi, current.play(midi));
      }
    } catch {
      fail();
    }
  }

  function release(input: Input) {
    if (held.current.has(input)) audio.current?.resume();
    end(input);
  }

  function cancelHiddenKey(row: PianoRow, keys: readonly { midi: number }[]) {
    const note = held.current.get('keyboard');
    if (note?.row === row && !keys.some(key => key.midi === note.midi)) end('keyboard', true);
  }

  function reset(row?: PianoRow) {
    if (row) {
      for (const [input, note] of held.current) if (note.row === row) end(input, true);
      return;
    }
    audio.current?.silence();
    held.current.clear();
    releaseByMidi.current.clear();
    setPressed(emptyRows());
  }

  function selectProgram(next: number) {
    reset();
    audio.current?.setProgram(next);
    setProgram(next);
  }

  return { pressed, audioError, loading, program, selectProgram, press, release, cancel: (input: Input) => end(input, true), cancelHiddenKey, reset };
}
