import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import * as alphaTab from '@coderline/alphatab';
const require = createRequire(import.meta.url);
const event = () => {
 const listeners = new Set();
 return { on(fn) { listeners.add(fn); return () => listeners.delete(fn); }, trigger(value) { for (const fn of listeners) fn(value); } };
};
class MemoryOutput {
 sampleRate = 44100; chunks = []; ready = event(); samplesPlayed = event(); sampleRequest = event();
 open() { this.ready.trigger(); }
 play() {} pause() {} destroy() {} activate() {} resetSamples() {}
 addSamples(samples) { this.chunks.push(samples.slice()); this.samplesPlayed.trigger(samples.length / 2); }
}
test('shipped SONiVOX renders distinct audible downbeats and weak beats, including with music muted', () => {
 const output = new MemoryOutput(), synth = new alphaTab.synth.AlphaSynth(output, 100);
 const file = new alphaTab.midi.MidiFile(), handler = new alphaTab.midi.AlphaSynthMidiFileHandler(file);
 handler.addTimeSignature(0,4,4);handler.addTempo(0,120);handler.finishTrack(0,3840);
 const native = path.dirname(path.dirname(require.resolve('@coderline/alphatab')));
 synth.loadSoundFont(new Uint8Array(readFileSync(path.join(native,'dist/soundfont/sonivox.sf2'))),false);
 synth.loadMidiFile(file);synth.setChannelMute(0,true);synth.metronomeVolume = .5;
 assert.equal(synth.hasSamplesForPercussion(76),true);assert.equal(synth.hasSamplesForPercussion(77),true);
 let finished = false;synth.finished.on(()=>{finished=true;});synth.play();
 for(let pulls=0;!finished && pulls<500;pulls++) output.sampleRequest.trigger();
 assert.equal(finished,true);
 const pcm = Float32Array.from(output.chunks.flatMap(chunk=>Array.from(chunk)));
 const energy = seconds => { const start=Math.round(seconds*44100)*2;let sum=0;for(let i=start;i<start+4410;i++)sum+=(pcm[i]??0)**2;return sum/4410; };
 assert.ok(energy(0)>1e-8,'downbeat is audible');assert.ok(energy(.5)>1e-8,'weak beat is audible');
 assert.ok(Math.abs(energy(0)-energy(.5))>1e-8,'accents are audibly distinct');
 synth.destroy();
});

test('vocal slides shape only the marked attack, even when another voice shares its channel and pitch', () => {
 const soundfont = new Uint8Array(readFileSync(path.join(
   path.dirname(path.dirname(require.resolve('@coderline/alphatab'))), 'dist/soundfont/sonivox.sf2'
 )));
 const render = (program, marks) => {
   const output = new MemoryOutput(), synth = new alphaTab.synth.AlphaSynth(output, 100);
   const file = new alphaTab.midi.MidiFile(), handler = new alphaTab.midi.AlphaSynthMidiFileHandler(file);
   handler.addTimeSignature(0, 4, 4);
   handler.addTempo(0, 120);
   handler.addProgramChange(0, 0, 0, program);
   for (const marked of marks) {
     handler.addNote(0, 0, 960, 69, 55, 0, marked ? { scoopTicks: 307, falloffTicks: 307 } : undefined);
   }
   handler.finishTrack(0, 1920);
   synth.loadSoundFont(soundfont, false);
   synth.loadMidiFile(alphaTab.model.JsonConverter.jsObjectToMidiFile(alphaTab.model.JsonConverter.midiFileToJsObject(file)));
   synth.metronomeVolume = 0;
   let finished = false;
   synth.finished.on(() => { finished = true; });
   synth.play();
   for (let pulls = 0; !finished && pulls < 500; pulls++) output.sampleRequest.trigger();
   assert.equal(finished, true);
   synth.destroy();
   return Float32Array.from(output.chunks.flatMap(chunk => Array.from(chunk)));
 };

 const plain = render(52, [false]);
 const slide = render(52, [true]);
 const together = render(52, [true, false]);
 let difference = 0, overlapError = 0;
 for (let i = 0; i < 44100; i++) {
   difference = Math.max(difference, Math.abs(slide[i] - plain[i]));
   overlapError = Math.max(overlapError, Math.abs(together[i] - slide[i] - plain[i]));
 }
 assert.ok(difference > 0.005, 'the vocal contour changes the rendered PCM');
 assert.ok(overlapError < 1e-5, 'the simultaneous unmarked unison keeps its original PCM');
 assert.deepEqual(render(0, [true]), render(0, [false]), 'the same mark plays at fixed pitch on acoustic piano');
});
