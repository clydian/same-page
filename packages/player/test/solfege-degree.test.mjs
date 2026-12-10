import assert from "node:assert/strict";
import test from "node:test";
import { Settings } from "@coderline/alphatab";
import { loadMusicXml } from "../src/engine.ts";
import { focusedSolfegeBeats, solfegeDegreeLabel } from "../src/solfege-degree.ts";

test("C major maps diatonic notes to movable-do degrees without octaves", () => {
  assert.deepEqual(
    [60, 62, 64, 65, 67, 69, 71, 72].map((value) => solfegeDegreeLabel(value, 0, 0)),
    ["1", "2", "3", "4", "5", "6", "7", "1"],
  );
});

test("key-signature accidentals belong to the scale and do not receive a prefix", () => {
  assert.equal(solfegeDegreeLabel(66, 1, 0), "7"); // F-sharp in G major
  assert.equal(solfegeDegreeLabel(70, -1, 0), "4"); // B-flat in F major
  assert.equal(solfegeDegreeLabel(61, -5, 0), "1"); // D-flat in D-flat major
});

test("chromatic alterations are written relative to the current key signature", () => {
  assert.equal(solfegeDegreeLabel(61, 0, 3), "♯1");
  assert.equal(solfegeDegreeLabel(61, 0, 5), "♭2");
  assert.equal(solfegeDegreeLabel(65, 1, 2), "♭7"); // F-natural in G major
  assert.equal(solfegeDegreeLabel(71, -1, 2), "♯4"); // B-natural in F major
  assert.equal(solfegeDegreeLabel(62, 0, 4), "♯♯1");
});

test("both syllable formats retain the written chromatic degree", () => {
  for (const [value, key, accidental, syllable] of [
    [61, 0, 3, "Di"], [61, 0, 5, "Ra"], [70, 0, 5, "Te"],
    [65, 1, 2, "Te"], // F-natural in G major
    [62, 0, 4, "♯♯Do"],
  ]) {
    assert.equal(solfegeDegreeLabel(value, key, accidental, "syllables"), syllable);
    assert.equal(solfegeDegreeLabel(value, key, accidental, "lowercase"), syllable.toLowerCase());
  }
  assert.equal(solfegeDegreeLabel(70, -1, 5, "lowercase"), "f"); // B-flat is in the key signature
  assert.equal(solfegeDegreeLabel(70, -1, 5, "syllables"), "Fa");
});

test("minor keys keep the key-signature-relative la-based convention", () => {
  assert.equal(solfegeDegreeLabel(69, 0, 0), "6"); // A in A minor / C major signature
  assert.equal(solfegeDegreeLabel(64, 1, 0), "6"); // E in E minor / G major signature
});

test("focused marks each voice's first attack in a continuous key section", () => {
  const key = (fifths, mode = 'major') => `<key><fifths>${fifths}</fifths><mode>${mode}</mode></key>`;
  const attributes = content => `<attributes>${content}</attributes>`;
  const note = (step = 'C', voice = 1, tie) => `<note>
    ${step ? `<pitch><step>${step}</step><octave>4</octave></pitch>` : '<rest/>'}
    <duration>1</duration>${tie ? `<tie type="${tie}"/>` : ''}<voice>${voice}</voice><type>quarter</type>
    ${tie ? `<notations><tied type="${tie}"/></notations>` : ''}
  </note>`;
  const c = note(), rest = note(null);
  const measures = [
    attributes(`<divisions>1</divisions>${key(0)}<time><beats>4</beats><beat-type>4</beat-type></time>`)
      + rest + c + c + note('C', 1, 'start')
      + '<backup><duration>4</duration></backup>' + note(null, 2).repeat(2) + note('D', 2).repeat(2),
    attributes(key(0)) + note('C', 1, 'stop') + c + c + note('C', 1, 'start'),
    attributes(key(1)) + note('C', 1, 'stop') + rest + c + c,
    c + c + attributes(key(0)) + c + c,
    attributes(key(0, 'minor')) + c.repeat(4),
    c + attributes(key(1)) + rest + attributes(key(0, 'minor')) + c + c,
  ];
  const bytes = new TextEncoder().encode(`<?xml version="1.0"?><score-partwise version="4.0">
    <part-list><score-part id="P"><part-name>Soprano</part-name></score-part></part-list>
    <part id="P">${measures.map((contents, index) => `<measure number="${index + 1}">${contents}</measure>`).join('')}</part>
  </score-partwise>`);
  const [track] = loadMusicXml(bytes, new Settings()).tracks;
  const selected = focusedSolfegeBeats(track);
  const locations = track.staves[0].bars.map(bar => bar.voices.map(voice =>
    voice.beats.flatMap((beat, index) => selected.has(beat) ? [index] : [])));
  assert.deepEqual(locations.map(voices => voices.filter(indices => indices.length)), [
    [[1], [2]], [], [[2]], [[2]], [[0]], [[2]],
  ]);
});
