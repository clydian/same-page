import { Environment, Settings } from '@coderline/alphatab';
import { loadPracticeSoundFont } from '../playback/practice-soundfont';
import { RhythmAudioRun } from '../rhythm-practice/audio-run';

export function openPiano(onInterrupt: () => void) {
  const run = new RhythmAudioRun(onInterrupt);
  const { context } = run;
  const lifetime = new AbortController();
  const waiting = new Map<number, 'held' | 'tap'>();
  let output: Awaited<ReturnType<typeof Environment.createLivePiano>> | undefined;
  const ready = run.prepare(async () => {
    const soundFont = await loadPracticeSoundFont();
    lifetime.signal.throwIfAborted();
    output = await Environment.createLivePiano(context, new Settings(), soundFont, lifetime.signal, onInterrupt);
    if (lifetime.signal.aborted) { output.close(); return; }
    for (const [key, state] of waiting) {
      output.noteOn(key);
      if (state === 'tap') output.noteOff(key);
    }
    waiting.clear();
  }, () => {});

  return {
    ready,
    close: () => {
      lifetime.abort();
      output?.close();
      waiting.clear();
      run.close();
    },
    silence: () => { waiting.clear(); output?.silence(); },
    // Some browsers grant audio activation at the end of the first touch.
    resume: () => {
      if (context.state === 'suspended') void context.resume().catch(onInterrupt);
    },
    play(midi: number) {
      if (output) output.noteOn(midi);
      else waiting.set(midi, 'held');
      return (cancelled: boolean) => {
        if (output) output.noteOff(midi);
        else if (cancelled) waiting.delete(midi);
        else waiting.set(midi, 'tap');
      };
    },
  };
}
