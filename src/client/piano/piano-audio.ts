import type { Environment } from '@coderline/alphatab';
import { RhythmAudioRun } from '../rhythm-practice/audio-run';

export const pianoSounds = [
  { program: 0, label: 'grandPiano' },
  { program: 4, label: 'electricPiano' },
  { program: 6, label: 'harpsichord' },
  { program: 8, label: 'celesta' },
  { program: 10, label: 'musicBox' },
  { program: 19, label: 'organ' },
  { program: 46, label: 'harp' },
] as const;

// The keyboard can preload without pulling the synth into every tool.
export async function preparePianoAudio() {
  const { Environment, Settings, loadPracticeSoundFont } = await import('./piano-resources');
  return { Environment, Settings, soundFont: await loadPracticeSoundFont() };
}

export function openPiano(onInterrupt: () => void, initialProgram: number) {
  const run = new RhythmAudioRun(onInterrupt);
  const { context } = run;
  const lifetime = new AbortController();
  const waiting = new Map<number, 'held' | 'tap'>();
  let program = initialProgram;
  let output: Awaited<ReturnType<typeof Environment.createLivePiano>> | undefined;
  const ready = run.prepare(async () => {
    const { Environment, Settings, soundFont } = await preparePianoAudio();
    lifetime.signal.throwIfAborted();
    output = await Environment.createLivePiano(context, new Settings(), soundFont, lifetime.signal, onInterrupt,
      pianoSounds.map(sound => sound.program));
    if (lifetime.signal.aborted) { output.close(); return; }
    output.setProgram(program);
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
    setProgram: (next: number) => { program = next; output?.setProgram(next); },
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
