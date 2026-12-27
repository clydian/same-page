import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import * as at from '@coderline/alphatab';
import {loadMusicXml, assignPlaybackChannels, preparePianoPlaybackMidi} from '../dist/engine.js';

// All fixtures here are short, independently authored controls, not score extracts.
const scoreXml = measures => `<score-partwise version="4.0"><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">${measures}</part></score-partwise>`;
const attrs = '<attributes><divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>';
const note = (step, octave, extra = '', chord = false) => `<note>${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>1</duration><type>quarter</type>${extra}</note>`;
function capture(xml, layout = at.LayoutMode.Page) {
  const settings = new at.Settings();
  settings.core.engine = 'svg';
  settings.core.enableLazyLoading = false;
  settings.display.staveProfile = at.StaveProfile.Score;
  settings.display.layoutMode = layout;
  const imported = loadMusicXml(new TextEncoder().encode(xml), settings);
  assignPlaybackChannels(imported.tracks);
  const score = at.model.JsonConverter.jsonToScore(at.model.JsonConverter.scoreToJson(imported));
  const renderer = new at.rendering.ScoreRenderer(settings);
  renderer.width = 1200;
  const pieces = [];
  renderer.error.on(error => { throw error; });
  renderer.partialRenderFinished.on(event => {
    if (typeof event.renderResult === 'string') pieces.push(event.renderResult);
  });
  try { renderer.renderScore(score, [0]); } finally { renderer.destroy(); }
  const file = new at.midi.MidiFile();
  const generator = new at.midi.MidiFileGenerator(score, settings, new at.midi.AlphaSynthMidiFileHandler(file));
  generator.applyTranspositionPitches = false;
  generator.generate();
  preparePianoPlaybackMidi(score, file, settings);
  const events = file.tracks.flatMap(track => track.events);
  const selected = kind => events.filter(event => event.constructor.name === kind).map(event => [event.tick, event.noteKey]);
  const svg = pieces.join('').replace(/&#x([0-9a-f]+);/gi, (_, value) => String.fromCodePoint(parseInt(value, 16))).replace(/&#(\d+);/g, (_, value) => String.fromCodePoint(+value));
  return {score, svg, events, on: selected('NoteOnEvent'), off: selected('NoteOffEvent'), bounds: generator.tickLookup.masterBars.map(bar => [bar.start, bar.end])};
}

const slur = (kind, number='1') => `<notations><slur type="${kind}" number="${number}" placement="above"/></notations>`;
function crossing(startNumber='1',stopNumber='1') {
 const first=note('C',5,`<staff>1</staff>${slur('start',startNumber)}`).replace('<type>quarter</type>','<voice>1</voice><type>quarter</type>');
 const last=note('C',3,`<staff>2</staff>${slur('stop',stopNumber)}`).replace('<type>quarter</type>','<voice>2</voice><type>quarter</type>');
 return scoreXml(`<measure number="1">${attrs.replace('<beats>1</beats>','<beats>2</beats>').replace('<clef>','<staves>2</staves><clef>').replace('</attributes>','<clef number="2"><sign>F</sign><line>4</line></clef></attributes>')}${first}${last}</measure>`);
}

// #498: two numbered slurs leave the same head. The short span takes
// placement from its stop; the long span's explicit start wins over its stop.
function sharedHead(short, long) {
  const marks = value => value ? `<notations>${value}</notations>` : '';
  const starts = (short ? '<slur type="start" number="1"/>' : '') +
    (long ? '<slur type="start" number="2" placement="below"/>' : '');
  const first = note('G', 3, marks(starts));
  const second = note('A', 3, short ? slur('stop', '1') : '');
  const last = note('B', 3, long ? slur('stop', '2') : '')
    .replace('<duration>1</duration><type>quarter</type>', '<duration>2</duration><type>half</type>');
  const header = attrs.replace('<beats>1', '<beats>4').replace('</clef>', '<clef-octave-change>-1</clef-octave-change></clef>');
  return scoreXml(`<measure number="1">${header}${first}${second}${last}</measure>`);
}

for (const layout of [at.LayoutMode.Page, at.LayoutMode.Horizontal]) {
  test(`numbered phrase slurs retain independent endpoints after JSON (${at.LayoutMode[layout]})`, () => {
    const curves = result => result.svg.match(/<path\b[^>]*>/g) ?? [];
    const both = capture(sharedHead(true, true), layout);
    const plain = capture(sharedHead(false, false), layout);
    const short = curves(capture(sharedHead(true, false), layout));
    const long = curves(capture(sharedHead(false, true), layout));
    assert.equal(short.length, 1);
    assert.equal(long.length, 1);
    assert.notDeepEqual(short, long);
    assert.deepEqual(curves(both).sort(), [...short, ...long].sort());
    assert.deepEqual(both.events, plain.events);
    const across = capture(crossing(), layout);
    const [first, last] = across.score.tracks[0].staves.flatMap(staff =>
      staff.bars.flatMap(bar => bar.voices.flatMap(voice => voice.beats.flatMap(beat => beat.notes))));
    assert.equal(first.slurDestination, last);
    assert.equal(curves(across).length, 1);
    assert.equal(curves(capture(crossing('1', '2'), layout)).length, 0);
  });

  test(`shared chord staccato shortens every member with one printed dot (${at.LayoutMode[layout]})`, () => {
    const got = capture(scoreXml(`<measure number="1">${attrs}${note('C', 5, '<notations><articulations><staccato/></articulations></notations>')}${note('E', 5, '', true)}${note('G', 5, '', true)}</measure>`), layout);
    assert.deepEqual(got.off, [[480, 72], [480, 76], [480, 79]]);
    assert.equal((got.svg.match(/[\uE4A2\uE4A3]/g) ?? []).length, 1);
  });
  test(`mordent uses the source whole step after Worker JSON (${at.LayoutMode[layout]})`, () => {
    const got = capture(scoreXml(`<measure number="1">${attrs}${note('B', 4, '<notations><ornaments><mordent/></ornaments></notations>')}</measure>`), layout);
    assert.deepEqual(got.on.map(event => event[1]), [71, 69, 71]);
  });
  test(`unchanged fifths do not print extra keys for mode changes (${at.LayoutMode[layout]})`, () => {
    const initial = attrs.replace('</attributes>', '<key><fifths>2</fifths><mode>major</mode></key></attributes>');
    const got = capture(scoreXml(`<measure number="1">${initial}${note('A', 4)}<attributes><key><fifths>2</fifths><mode>minor</mode></key></attributes>${note('A', 4)}</measure>`), layout);
    assert.equal((got.svg.match(/\uE262/g) ?? []).length, 2);
    assert.equal(got.score.tracks[0].staves[0].bars[0].notationChanges?.[0]?.keySignatureType, at.model.KeySignatureType.Minor);
  });
  test(`paired tremolo keeps the complete alternating sequence (${at.LayoutMode[layout]})`, () => {
    const paired = readFileSync(new URL('./fixtures/native-paired-tremolo.musicxml', import.meta.url), 'utf8');
    const explicit = readFileSync(new URL('./fixtures/native-paired-tremolo-control.musicxml', import.meta.url), 'utf8');
    const got = capture(paired, layout), control = capture(explicit, layout);
    assert.deepEqual(got.on, control.on);
    assert.deepEqual(got.off, control.off);
    assert.deepEqual(got.bounds, control.bounds);
    assert.equal(got.on.length, 36);
  });
}
test('an explicit secondary tie survives shared chord staccato', () => {
  const xml = scoreXml(`<measure number="1">${attrs}${note('C', 5, '<notations><articulations><staccato/></articulations></notations>')}${note('E', 5, '<notations><tied type="start"/></notations>', true)}</measure><measure number="2">${note('E', 5, '<notations><tied type="stop"/></notations>')}</measure>`);
  const got = capture(xml);
  assert.deepEqual(got.on, [[0, 72], [0, 76]]);
  assert.deepEqual(got.off, [[480, 72], [1920, 76]]);
});
test('bar-end clef stays at the end and becomes the following bar context', () => {
  const initial = attrs.replace('<sign>G</sign><line>2</line>', '<sign>F</sign><line>4</line>');
  const got = capture(scoreXml(`<measure number="1">${initial}${note('G', 2)}<attributes><clef><sign>G</sign><line>2</line></clef></attributes></measure><measure number="2">${note('G', 4)}</measure>`));
  const bars = got.score.tracks[0].staves[0].bars;
  assert.equal(bars[0].clef, at.model.Clef.F4);
  assert.equal(bars[0].notationChanges?.[0]?.clef, at.model.Clef.G2);
  assert.equal(bars[1].clef, at.model.Clef.G2);
  assert.deepEqual(got.on, [[0, 43], [960, 67]]);
});
test('an octave line on staff1 leaves staff2 written height and sound unchanged', () => {
  const xml = scoreXml(`<measure number="1"><attributes><divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>G</sign><line>2</line></clef></attributes><direction><direction-type><octave-shift type="down" size="8"/></direction-type><staff>1</staff></direction><note><pitch><step>C</step><octave>6</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><staff>1</staff></note><backup><duration>1</duration></backup><note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>2</voice><type>quarter</type><staff>2</staff></note></measure>`);
  const got = capture(xml);
  const lower = got.score.tracks[0].staves[1].bars[0].voices.flatMap(voice => voice.beats).flatMap(beat => beat.notes)[0];
  assert.equal(lower.realValue, 60);
  assert.equal(lower.displayValue, 60);
  assert.deepEqual(got.on.map(event => event[1]).sort((a, b) => a - b), [60, 84]);
});
// A roll is a subdivision, not a fixed repetition count per printed long note.
for (const [type, quarters, count] of [['half', 2, 8], ['whole', 4, 16]]) {
  test(`two-stroke single tremolo keeps sixteenth-note attacks on a ${type}`, () => {
    const header = attrs.replace('<beats>1</beats>', `<beats>${quarters}</beats>`);
    const xml = scoreXml(`<measure number="1">${header}<note><pitch><step>C</step><octave>4</octave></pitch><duration>${quarters}</duration><type>${type}</type><notations><ornaments><tremolo type="single">2</tremolo></ornaments></notations></note></measure>`);
    const got = capture(xml);
    assert.deepEqual(got.on, Array.from({length:count}, (_, i) => [240 * i, 60]));
    assert.equal(got.off.at(-1)[0], quarters * 960);
    assert.deepEqual(got.bounds, [[0, quarters * 960]]);
  });
}
test('the last rolled stroke sustains into a plain tied destination without new attacks', () => {
  const rolled = '<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/><type>quarter</type><notations><tied type="start"/><ornaments><tremolo type="single">2</tremolo></ornaments></notations></note>';
  const held = '<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/><type>quarter</type><notations><tied type="stop"/></notations></note>';
  const got = capture(scoreXml(`<measure number="1">${attrs}${rolled}</measure><measure number="2">${held}</measure>`));
  assert.deepEqual(got.on, [[0,60],[240,60],[480,60],[720,60]]);
  assert.equal(got.off.at(-1)[0],1920);
  assert.deepEqual(got.bounds,[[0,960],[960,1920]]);
});

test('second ending uses the repeat pass even on its first visit, with cue notes silent', () => {
  const second = note('C', 4).replace('<note>', '<note time-only="2">');
  const cue = note('E', 4, '', true).replace('<chord/>', '<chord/><cue/>');
  const ending = n => `<barline location="left"><ending number="${n}" type="start"/></barline>`;
  const got = capture(scoreXml(`<measure number="1">${attrs}<barline location="left"><repeat direction="forward"/></barline>${second}${cue}</measure>
    <measure number="2">${ending(1)}${second}<barline location="right"><repeat direction="backward" times="2"/></barline></measure>
    <measure number="3">${ending(2)}${second}</measure>`));
  assert.deepEqual(got.on, [[1920, 60], [2880, 60]]);
  assert.deepEqual(got.off, [[2880, 60], [3840, 60]]);
});

test('mid-measure key changes begin on the written beat and carry into the next measure', () => {
  const got = capture(scoreXml(`<measure number="1">${attrs.replace('<beats>1', '<beats>2')}${note('A', 4)}
    <attributes><key><fifths>1</fifths></key></attributes>${note('A', 4)}</measure>
    <measure number="2">${note('G', 4)}</measure>`));
  const [first, next] = got.score.tracks[0].staves[0].bars;
  assert.deepEqual([first.getKeySignatureAt(0), first.getKeySignatureAt(960), next.keySignature], [0, 1, 1]);
  assert.match(got.svg, /\uE262/);
  assert.deepEqual(got.on, [[0,69],[960,69],[1920,67]]);
});

test('a tied vocal attack keeps its scoop and final falloff through the score round trip', () => {
  const segment = (tie, mark) => note('A', 4, `<tie type="${tie}"/><notations><tied type="${tie}"/><articulations><${mark}/></articulations></notations>`);
  const { svg, on, events } = capture(scoreXml(
    `<measure number="1">${attrs}${segment('start', 'scoop')}</measure><measure number="2">${segment('stop', 'falloff')}</measure>`));
  assert.deepEqual(on, [[0, 69]]);
  for (const glyph of ['\uE5D0', '\uE5D7']) assert.equal(svg.split(glyph).length, 2);
  const bends = events.filter(event => event instanceof at.midi.NoteBendEvent && event.slideId);
  assert.ok(bends[0].tick < 480);
  assert.equal(bends.at(-1).tick, 1920);
});

test('lyrics connect syllables and held vowels, hidden rests keep their time', () => {
  const words = '<lyric><syllabic>begin</syllabic><text>lu</text></lyric>';
  const held = '<lyric><syllabic>end</syllabic><text>na</text><extend type="start"/></lyric>';
  const stop = '<lyric><extend type="stop"/></lyric>';
  const rest = '<note print-object="no"><rest/><duration>1</duration><type>quarter</type></note>';
  const xml = scoreXml(`<measure number="1">${attrs.replace('<beats>1', '<beats>4')}${note('C', 4, words)}${note('D', 4, held)}${note('E', 4, stop)}${rest}</measure>`);
  const control = capture(xml.replace('print-object="no"', '').replaceAll(/<extend [^>]+\/>/g, '').replace('begin', 'single'));
  for (const layout of [at.LayoutMode.Page, at.LayoutMode.Horizontal]) {
    const result = capture(xml, layout);
    assert.match(result.svg, />-<\/text>/);
    assert.match(result.svg, /<rect [^>]*height="0.75"/);
    assert.match(control.svg, /\uE4E5/);
    assert.doesNotMatch(result.svg, /\uE4E5/);
    assert.deepEqual(result.events, control.events);
  }
});

test('fractional forward and backup do not insert a microscopic spacing beat', () => {
  const header = attrs.replace('<divisions>1', '<divisions>7').replace('<beats>1', '<beats>2');
  const move = '<backup><duration>7</duration></backup><forward><duration>11</duration><voice>2</voice></forward><backup><duration>4</duration></backup>';
  const beat = note('D', 4).replace('<duration>1', '<duration>7');
  const xml = scoreXml(`<measure number="1">${header}${beat}${move}${beat}</measure>`);
  const result = capture(xml);
  assert.deepEqual(result.score.tracks[0].staves[0].bars[0].voices[0].beats.map(b => b.displayDuration), [960, 960]);
  assert.deepEqual(result.events, capture(xml.replace(move, '')).events);
});
