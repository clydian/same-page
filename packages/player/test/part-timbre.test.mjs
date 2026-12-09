import assert from 'node:assert/strict';
import test from 'node:test';
import * as at from '@coderline/alphatab';
import { loadPreparedMusicXml, prepareMusicXmlForPlaybackBytes, assignPlaybackChannels, preparePianoPlaybackMidi } from '../src/engine.ts';
import { musicXmlPartTimbres } from '../src/musicxml-direction-timing.ts';
import { applyMusicXmlTimbres } from '../src/timbre-profile.ts';
import { PartTimbres } from '../src/part-timbre.ts';

const xml = `<score-partwise version="4.0"><part-list>${['Piano', 'Soprano'].map((name,i)=>`<score-part id="P${i}"><part-name>${name}</part-name><midi-instrument id="I${i}"><midi-channel>1</midi-channel><midi-program>1</midi-program></midi-instrument></score-part>`).join('')}</part-list>${[0,1].map(i=>`<part id="P${i}"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef><sign>G</sign><line>2</line></clef></attributes><note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type><staff>1</staff></note><backup><duration>4</duration></backup><note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><voice>2</voice><type>whole</type><staff>2</staff></note></measure></part>`).join('')}</score-partwise>`;
const dump = file => file.tracks.flatMap(t=>t.events).map(e=>JSON.stringify(e));
function playbackScore(prepared, settings) {
  const score = loadPreparedMusicXml(prepared, settings);
  assignPlaybackChannels(score.tracks);
  applyMusicXmlTimbres(score.tracks, musicXmlPartTimbres(prepared));
  return score;
}

function piece() {
  const bytes = new TextEncoder().encode(xml), original = bytes.slice(), settings = new at.Settings();
  const score = playbackScore(prepareMusicXmlForPlaybackBytes(bytes), settings);
  // A later source instrument/bank change must be suppressed only while overridden.
  for (const [type,value] of [[at.model.AutomationType.Instrument,4],[at.model.AutomationType.Bank,1]]) {
    const automation = new at.model.Automation(); automation.type=type; automation.value=value;
    score.tracks[0].staves[0].bars[0].voices[0].beats[0].automations.push(automation);
  }
  const model = JSON.stringify(at.model.JsonConverter.scoreToJsObject(score));
  const file = new at.midi.MidiFile(), generator = new at.midi.MidiFileGenerator(score,settings,new at.midi.AlphaSynthMidiFileHandler(file));
  generator.applyTranspositionPitches=false; generator.generate(); preparePianoPlaybackMidi(score,file,settings);
  return {score,file,bytes,original,model};
}

test('one part changes across its staves, another part/piece stays exact, and score restores all prepared MIDI and automation',()=>{
  const first=piece(), second=piece(), baseline=dump(first.file), otherPiece=dump(second.file);
  assert.deepEqual(first.score.tracks.map(t=>t.staves.length),[2,2]);
  const choices=new PartTimbres(first.score), otherChoices=new PartTimbres(second.score);
  assert.equal(choices.get(0),'score'); assert.equal(first.score.tracks[1].playbackInfo.program,0);
  for(const [choice,program] of [['aahs',52],['oohs',53],['piano',0]]) {
    choices.set(0,choice); choices.apply(first.file);
    const events=first.file.tracks.flatMap(t=>t.events);
    const programs=events.filter(e=>e instanceof at.midi.ProgramChangeEvent && e.channel===0);
    assert.ok(programs.length>=2); assert.ok(programs.every(e=>e.program===program));
    assert.ok(events.filter(e=>e instanceof at.midi.ControlChangeEvent && e.channel===0 && [0,32].includes(e.controller)).every(e=>e.value===0));
    assert.deepEqual(events.filter(e=>e.channel!==0).map(e=>JSON.stringify(e)),baseline.filter(e=>JSON.parse(e).channel!==0));
    assert.deepEqual(events.filter(e=>e instanceof at.midi.NoteOnEvent).map(e=>e.track),[0,0,1,1]);
    otherChoices.apply(second.file); assert.deepEqual(dump(second.file),otherPiece); assert.equal(otherChoices.get(0),'score');
  }
  choices.set(0,'score'); choices.apply(first.file); assert.deepEqual(dump(first.file),baseline);
  assert.equal(JSON.stringify(at.model.JsonConverter.scoreToJsObject(first.score)),first.model);
  assert.deepEqual(first.bytes,first.original);
});

test('XML instruments take priority, recognizable names supply a preset, and other parts default to choir',()=>{
  const parts = [
    { name: 'Soprano', instrument: 'Voice', program: 1, expected: 'piano' },
    { name: '女高', expected: 'aahs' },
    { name: 'Track 3', instrument: 'Harp', expected: 'harp' },
    { name: '钢琴伴奏', expected: 'piano' },
    { name: 'Piano', program: 54, expected: 'oohs' },
    { name: 'Track 6', opening: 1, expected: 'piano' },
  ];
  const declarations = parts.map(({ name, instrument, program }, i) => `<score-part id="P${i}">
    <part-name>${name}</part-name>
    ${instrument ? `<score-instrument id="I${i}"><instrument-name>${instrument}</instrument-name></score-instrument>` : ''}
    ${program ? `<midi-instrument id="I${i}"><midi-program>${program}</midi-program></midi-instrument>` : ''}
  </score-part>`).join('');
  const measures = parts.map(({ opening }, i) => `<part id="P${i}"><measure number="1">
    <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
    ${opening ? `<direction><sound><midi-instrument id="I${i}"><midi-program>${opening}</midi-program></midi-instrument></sound></direction>` : ''}
    <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
  </measure></part>`).join('');
  const prepared = prepareMusicXmlForPlaybackBytes(new TextEncoder().encode(`<score-partwise version="4.0"><part-list>${declarations}</part-list>${measures}</score-partwise>`));
  const settings = new at.Settings(), score = playbackScore(prepared, settings);
  assert.deepEqual(musicXmlPartTimbres({ ...prepared, partTimbres: undefined }), prepared.partTimbres);
  const file=new at.midi.MidiFile();new at.midi.MidiFileGenerator(score,settings,new at.midi.AlphaSynthMidiFileHandler(file)).generate();preparePianoPlaybackMidi(score,file,settings);
  const choices=new PartTimbres(score),before=dump(file);choices.apply(file);
  const defaults = () => parts.map((_, id) => choices.getDefault(id));
  const expected = parts.map(part => part.expected);
  assert.deepEqual(defaults(), expected);
  choices.set(1, 'piano'); choices.apply(file);
  assert.deepEqual(defaults(), expected);
  choices.set(1, 'score'); choices.apply(file);
  assert.deepEqual(dump(file),before);
  const classify=events=>{const midi=new at.midi.MidiFile();events.forEach(e=>midi.addEvent(e));const value=new PartTimbres(score);value.apply(midi);return value.getDefault(0);};
  const program=(tick,value)=>new at.midi.ProgramChangeEvent(0,tick,0,value),note=tick=>new at.midi.NoteOnEvent(0,tick,0,60,80);
  assert.equal(classify([program(0,52),note(0),program(960,52),note(960)]),'aahs','repeated program is the same default');
  assert.equal(classify([program(0,52),note(0),program(960,46)]),'aahs','silent program declarations do not imply a sounding change');
  assert.equal(classify([program(0,52),note(0),program(960,46),note(960)]),null,'different sounding defaults stay generic');
  assert.equal(classify([program(0,52),new at.midi.ControlChangeEvent(0,0,0,at.midi.ControllerType.BankSelectFine,1),note(0)]),null);
  assert.equal(classify([program(0,90),note(0)]),null,'unverified preset stays generic');
});
