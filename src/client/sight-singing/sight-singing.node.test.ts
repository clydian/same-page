import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { midi, model, rendering, Settings, StaveProfile } from '@coderline/alphatab';
import { TONE_PROFILES } from '@same-page/player/timbre-profile';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { renderPracticeClicks } from '../playback/practice-metronome';
import { exportPracticeAudio } from '../playback/practice-soundfont';
import { createChoirBacking } from './choir-backing';
import { buildMelody, loadMelodyScore, melodyAtSpeed, otherPartsPlayback, targetPitches, voicePlayback, type Melody } from './melody';
import { publicExercises } from './public-exercises';
import { previewDuration, startingPitch } from './note-preview';
import { notationScore } from './notation-score';
import { notationFeedbackAtVisit, type NotationFeedback } from './notation-feedback';
import { assessNotes, createPitchReader, formatCents, frequency, pitchWindowSize, sightSingingExtraBadge, takeScore } from './pitch-feedback';
import { createLivePitch } from './live-pitch';
import { nearbyPracticeRanks } from './practice-ranking';
import { octaveGuides, pitchFramesConnect } from './pitch-trace';
import { calibrationTimes, calibrationTone, estimateRecordingLatency, recordingOffsetFrames } from './recording-latency';
import { keyPitchClasses, staffPitchY } from './staff-pitch';
import { groupSingingParts, preferredPracticePart, reviewSingingPart, selectSingingPart } from './singing-part';
import { alignSingingTake } from './take-alignment';

it('shows two neighbors on either side of a new best and keeps equal or higher personal bests', () => {
  const saved = { id: 'saved', score: 80, own: true };
  const board = [...[99, 98, 95, 90, 85].map(score => ({ id: String(score), score, own: false })), saved,
    ...[75, 70].map(score => ({ id: String(score), score, own: false }))];
  const attempt = { id: 'current', score: 90, own: true };
  expect(nearbyPracticeRanks([], attempt)).toEqual([{ row: attempt, place: 1, tied: false }]);
  expect(nearbyPracticeRanks(board, attempt).map(({ row, place, tied }) => [row.id, place, tied])).toEqual([
    ['95', 3, false], ['90', 4, true], ['current', 4, true], ['85', 6, false], ['75', 7, false],
  ]);
  for (const score of [80, 75]) {
    expect(nearbyPracticeRanks(board, { ...attempt, score }).find(({ row }) => row.own)?.row).toBe(saved);
  }
});

const bytes = (text: string) => new TextEncoder().encode(text);
const pitch = (step: string, octave = 4) => `<pitch><step>${step}</step><octave>${octave}</octave></pitch>`;
const note = (step: string, tie?: 'start' | 'stop') => `<note>${pitch(step)}<duration>1</duration>${tie ? `<tie type="${tie}"/>` : ''}<type>quarter</type>${tie ? `<notations><tied type="${tie}"/></notations>` : ''}</note>`;
const xml = `<?xml version="1.0"?><score-partwise version="4.0">
<part-list><score-part id="P1"><part-name>Soprano</part-name></score-part><score-part id="P2"><part-name>Alto</part-name></score-part></part-list>
<part id="P1"><measure number="0" implicit="yes"><attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes><direction><sound tempo="120"/></direction>${note('A')}</measure>
<measure number="1"><barline location="left"><repeat direction="forward"/></barline>${note('C', 'start')}<direction><sound tempo="60"/></direction>${note('C', 'stop')}</measure>
<measure number="2"><note><rest/><duration>1</duration><type>quarter</type></note>${note('G')}<barline location="right"><repeat direction="backward"/></barline></measure></part>
<part id="P2"><measure number="0" implicit="yes"><attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>${note('G')}</measure>
<measure number="1">${note('F')}<note><chord/>${pitch('A')}<duration>1</duration><type>quarter</type></note>${note('E')}</measure>
<measure number="2">${note('F')}${note('D')}</measure></part></score-partwise>`;

function melodyOf(input: string | Uint8Array = xml, first = 0, last = 4) {
  const document = loadMelodyScore(typeof input === 'string' ? bytes(input) : input);
  const melody = buildMelody(document, document.voices[0], first, last);
  if (typeof melody === 'string') throw new Error(melody);
  return { document, melody };
}

it('keeps the Bach pickup and final partial bar on the same clock for scoring and replay', () => {
  const phrase = publicExercises.find(exercise => exercise.id === 'bach-253')!;
  const { document, melody } = melodyOf(phrase.xml, 0, 2);
  expect(melody.duration).toBe(6);
  const targets = melody.notes.map(({ midi, start, end }) => ({ midi, start, end }));
  expect(targets.map(({ midi, start }) => [midi, start])).toEqual([
    [69, 0], [69, .75], [71, 1.125], [73, 1.5], [69, 2.25], [66, 3], [68, 3.75], [69, 4.5], [71, 5.25],
  ]);
  expect(voicePlayback(document, document.voices[0], melody, 'answer')).toEqual(targets);
});

it('cues the first scored attack after rests, including the earliest line of a divided part', () => {
  const { document, melody } = melodyOf(xml, 2, 2);
  const voice = document.voices[0];
  const first = { voice, melody };
  expect(startingPitch([first])?.hit).toMatchObject({ midi: 67, bar: 2, beatIndex: 1 });
  const earlier = { voice: { ...voice, voice: 1 }, melody: { ...melody, notes: [
    { ...melody.notes[0], midi: 65, start: 0, beatIndex: 0 },
  ] } };
  expect(startingPitch([first, earlier])?.hit).toMatchObject({ voice: 1, midi: 65 });
  const excerpt = buildMelody(document, document.voices[1], 2, 2, { firstBeat: 2 });
  if (typeof excerpt === 'string') throw new Error(excerpt);
  expect(startingPitch([{ voice: document.voices[1], melody: excerpt }])?.hit).toMatchObject({ midi: 62, beatIndex: 1 });
});

it('matches the starting pitch and tapped duration across ties, tempo changes and practice speeds', () => {
  const { document, melody } = melodyOf(xml, 1, 1);
  const line = { voice: document.voices[0], melody };
  const parts = groupSingingParts([line], voice => voice.name);
  const cue = startingPitch([{ ...line, melody: melodyAtSpeed(melody, .75) }])!;
  expect(cue.duration).toBeCloseTo(2);
  expect(previewDuration(document, parts, melody, cue.hit, .75)).toBeCloseTo(cue.duration);
  expect(previewDuration(document, parts, melody, { ...cue.hit, beatIndex: 1 }, 1)).toBeCloseTo(1);
  expect(previewDuration(document, parts, melody, { ...cue.hit, track: 1, midi: 65 }, 1)).toBeCloseTo(.5);
});

it('chooses a single delay by the score, recognizes zero and counts missing notes at a capture edge', () => {
  const { document, melody } = melodyOf();
  const notes = [60, 64, 67, 62, 69].map((midi, i) => ({ midi, start: i * .16, end: (i + 1) * .16, bar: 0, visit: 0 }));
  const lines: Parameters<typeof reviewSingingPart>[0] = [{ voice: document.voices[0], melody: { ...melody, notes, duration: .8 }, answer: [] }];
  const capture = (delay: number, preset = 0, end = 1.5) =>
    Array.from({ length: Math.floor((end + .7) / .002) }, (_, i) => {
      const time = i * .002 - .7;
      const sungTime = time - delay;
      const note = notes.find(note => sungTime >= note.start + .052 && sungTime < note.end - .052);
      return { time: time - preset / 1000, midi: note?.midi ?? null };
    });
  const delayed = capture(.342, 70);
  expect(reviewSingingPart(lines, delayed, 0).score.percent).toBeLessThan(100);
  const best = alignSingingTake(lines, delayed, 70);
  if (best.kind !== 'aligned') throw new Error('Expected singing alignment');
  expect(best.review.score).toMatchObject({ total: 5, matched: 5, percent: 100 });
  expect(best.delay).toBeGreaterThan(310);
  expect(best.delay).toBeLessThanOrEqual(342);
  expect(alignSingingTake(lines, capture(0), 0)).toMatchObject({ delay: 0, review: { score: { percent: 100 } } });
  const cut = alignSingingTake(lines, capture(.342, 70, .99), 70);
  expect(cut).toMatchObject({ kind: 'aligned', review: { score: { total: 5, matched: 4, percent: 80 } } });
  expect(alignSingingTake(lines, delayed.map((frame, i) => ({ ...frame, midi: i === 400 ? 60 : null })), 70)).toEqual({ kind: 'insufficientPitch' });
  expect(alignSingingTake(lines, delayed.map(frame => ({ ...frame, midi: 66 })), 70)).toEqual({ kind: 'noPitchMatch' });
});

it('engraves incoming ties and phrase slurs within the selected practice measures', () => {
  const slur = (step: string, type: 'start' | 'stop') => note(step)
    .replace('</note>', `<notations><slur type="${type}" number="1"/></notations></note>`);
  const source = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list><part id="P1">
    <measure number="1"><attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>${slur('A', 'start')}${note('C', 'start')}</measure>
    <measure number="2">${note('C', 'stop')}${slur('D', 'stop')}</measure>
    <measure number="3">${note('E')}${note('F')}</measure>
    <measure number="4">${note('G')}${note('A')}</measure></part></score-partwise>`;
  const { document, melody } = melodyOf(source, 1, 2);
  const [first, last] = [melody.measures[0].bar, melody.measures.at(-1)!.bar];
  const { score, tracks } = notationScore(document.score, document.voices[0], true, first, last);
  const settings = new Settings();
  settings.core.engine = 'svg';
  settings.core.enableLazyLoading = false;
  settings.display.staveProfile = StaveProfile.Score;
  settings.display.startBar = first + 1;
  settings.display.barCount = last - first + 1;
  const renderer = new rendering.ScoreRenderer(settings);
  const errors: unknown[] = [], surfaces: string[] = [];
  renderer.width = 700;
  renderer.error.on(error => errors.push(error));
  renderer.partialRenderFinished.on(({ renderResult }) => {
    if (typeof renderResult === 'string') surfaces.push(renderResult);
  });
  try {
    renderer.renderScore(score, tracks);
    expect(errors).toEqual([]);
    expect(renderer.boundsLookup?.staffSystems.flatMap(system => system.bars.map(bar => bar.index))).toEqual([1, 2]);
    expect([...surfaces.join('').matchAll(/<path d=" M[^"<>]+ C[^"<>]+ C[^"<>]+ z"/g)]).toHaveLength(2);
  } finally {
    renderer.destroy();
  }
});

it('keeps the pickup, rests, tie, tempo changes and repeat visits on one score timeline', () => {
  const { document, melody } = melodyOf();
  expect(document.visits).toEqual([
    { number: '0' }, { number: '1', visit: 1 }, { number: '2', visit: 1 }, { number: '1', visit: 2 }, { number: '2', visit: 2 },
  ]);
  expect(document.voices.map(voice => voice.name)).toEqual(['Soprano', 'Alto']);
  expect(melody.notes.slice(0, 3)).toEqual([
    { midi: 69, start: 0, end: .5, visit: 0, bar: 0, beatIndex: 0 },
    { midi: 60, start: .5, end: 2, visit: 1, bar: 1, beatIndex: 0 },
    { midi: 67, start: 3, end: 4, visit: 2, bar: 2, beatIndex: 1 },
  ]);
  expect(melody.staffBeats.slice(0, 5).map(beat => [beat.start, beat.end, beat.bar, beat.pitches])).toEqual([
    [0, .5, 0, [69]], [.5, 1, 1, [60]], [1, 2, 1, [60]], [2, 3, 2, []], [3, 4, 2, [67]],
  ]);
  const secondPass = buildMelody(document, document.voices[0], 3, 4) as Melody;
  expect(secondPass.notes[0]).toMatchObject({ start: 0, visit: 3 });
  expect(secondPass.notes[1].start).toBe(secondPass.measures[1].start + 1);
  expect(melody.clicks.slice(0, 5)).toEqual([
    { time: 0, accent: 2 }, { time: .5, accent: 2 }, { time: 1, accent: 0 }, { time: 2, accent: 2 }, { time: 3, accent: 0 },
  ]);
  const slower = melodyAtSpeed(melody, .5);
  expect([slower.duration, slower.notes[1].end, slower.beatSeconds, slower.measures[1].start]).toEqual([16, 4, 1, 1]);
  expect(slower.clicks[3]).toEqual({ time: 4, accent: 2 });
  const alto = buildMelody(document, document.voices[1], 1, 1) as Melody;
  expect(alto.notes[0].chord).toEqual([65, 69]);
  for (const [midi, target, status] of [[65.12, 65, 'inTune'], [65.36, 65, 'sharp'], [68.62, 69, 'flat'], [67.6, 69, 'wrongNote']] as const) {
    expect(assessNotes(alto.notes, [{ time: .25, midi }])[0]).toMatchObject({ target, status });
  }
});

const ornament = (step: string, slash = 'no') => `<note><grace slash="${slash}"/>${pitch(step)}<type>eighth</type></note>`;
const timed = (step: string, duration: number, type: string, extra = '') =>
  `<note>${pitch(step)}<duration>${duration}</duration><type>${type}</type>${extra}</note>`;
const attributes = '<attributes><divisions>16</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>';
const spoken = '<note><unpitched><display-step>E</display-step><display-octave>4</display-octave></unpitched><duration>8</duration><type>eighth</type><notehead>x</notehead></note>';
const graceXml = `<score-partwise version="4.0">
<part-list><score-part id="S"><part-name>Soprano</part-name></score-part>
<score-part id="A"><part-name>Alto</part-name></score-part><score-part id="P"><part-name>Piano</part-name></score-part></part-list>
<part id="S"><measure number="1">${attributes}<direction><sound tempo="120"/></direction>
${ornament('D')}${timed('G', 16, 'quarter')}${spoken}${timed('C', 2, '32nd')}${timed('F', 6, '16th', '<dot/>')}</measure>
<measure number="2">${ornament('E', 'yes')}${timed('A', 32, 'half')}</measure></part>
<part id="A"><measure number="1">${attributes}
${timed('E', 32, 'half').replace('<note>', '<note time-only="1">')}<backup><duration>32</duration></backup>
<note>${pitch('B', 3)}<duration>32</duration><voice>2</voice><type>half</type></note></measure>
<measure number="2">${timed('F', 32, 'half')}</measure></part>
<part id="P"><measure number="1">${attributes}${timed('C', 32, 'half')}</measure>
<measure number="2">${timed('D', 32, 'half')}</measure></part></score-partwise>`;

it('plays the grace and the equally short measured note, scoring only timed pitched notes', () => {
  const { document, melody } = melodyOf(graceXml, 0, 0);
  const soprano = document.voices[0];
  expect(melody.notes.map(({ midi, start, end }) => [midi, start, end])).toEqual([
    [67, .0625, .5], [60, .75, .8125], [65, .8125, .9375],
  ]);
  expect(voicePlayback(document, soprano, melody)).toEqual([
    { midi: 62, start: 0, end: .0625 }, { midi: 67, start: .0625, end: .5 },
    { midi: 60, start: .75, end: .8125 }, { midi: 65, start: .8125, end: .9375 },
  ]);
  expect(document.score.tracks[0].staves[0].bars[0].voices[0].beats[0].graceType).not.toBe(model.GraceType.None);
  for (const entry of [62, 67]) {
    const frames = Array.from({ length: 200 }, (_, index) => {
      const time = index / 200;
      const midi = time < .0625 ? entry : time < .5 ? 67 : time < .75 ? null : time < .8125 ? 60 : 65;
      return { time, midi };
    });
    expect(takeScore(assessNotes(melody.notes, frames))).toMatchObject({ total: 3, matched: 3, percent: 100 });
    expect(assessNotes(melody.notes, frames.map(frame => frame.midi === 60 ? { ...frame, midi: 65 } : frame))[1].status).toBe('wrongNote');
  }
  const secondBeat = buildMelody(document, soprano, 0, 0, { firstBeat: 2 }) as Melody;
  expect(secondBeat.leadIn).toBe(.5);
  expect(secondBeat.notes.filter(note => note.start >= secondBeat.leadIn).map(note => note.midi)).toEqual([60, 65]);
});

it('keeps playable lanes independent of scoring and includes a before-beat grace at the opening', () => {
  const { document, melody } = melodyOf(graceXml, 0, 0);
  const [soprano, alto, lower, piano] = document.voices;
  expect(document.singingVoices.map(voice => voice.id)).toEqual([soprano.id, alto.id, lower.id]);
  expect(piano.name).toBe('Piano');
  expect(buildMelody(document, alto, 0, 0)).toBe('unsupportedMelody');
  expect(voicePlayback(document, alto, melody)?.flatMap(targetPitches)).toEqual([64]);
  expect(voicePlayback(document, lower, melody)?.flatMap(targetPitches)).toEqual([59]);
  expect(voicePlayback(document, piano, melody)?.flatMap(targetPitches)).toEqual([60]);
  const opening = buildMelody(document, soprano, 1, 1) as Melody;
  expect(opening.leadIn).toBe(.0625);
  expect(opening.notes.map(({ midi, start }) => [midi, start])).toEqual([[69, .0625]]);
  expect(voicePlayback(document, soprano, opening)).toEqual([
    { midi: 64, start: 0, end: .0625 }, { midi: 69, start: .0625, end: 1.0625 },
  ]);
  expect(voicePlayback(document, alto, opening)).toEqual([{ midi: 65, start: .0625, end: 1.0625 }]);
});

it('keeps the distinct source lanes and preserves rhythm practice choices', () => {
  const backup = '<backup><duration>32</duration></backup>';
  const unpitched = spoken.replace('<duration>8</duration><type>eighth</type>', '<duration>32</duration><voice>2</voice><type>half</type>');
  const cue = timed('D', 32, 'half', '<voice>3</voice>').replace('<note>', '<note><cue/>');
  const percussion = attributes.replace('</attributes>', '<clef><sign>percussion</sign></clef></attributes>');
  const document = loadMelodyScore(bytes(`<score-partwise version="4.0">
<part-list><score-part id="S"><part-name>Soprano</part-name></score-part>
<score-part id="P"><part-name>Piano</part-name></score-part>
<score-part id="D"><part-name>Drums</part-name></score-part></part-list>
<part id="S"><measure number="1">${attributes}${timed('C', 32, 'half')}${backup}${unpitched}${backup}${cue}</measure></part>
<part id="P"><measure number="1">${attributes}${timed('E', 32, 'half')}</measure></part>
<part id="D"><measure number="1">${percussion}${unpitched}</measure></part></score-partwise>`));

  const labels = (voices: typeof document.voices) => voices.map(({ id, multiple }) => [id, multiple]);
  expect(labels(document.voices)).toEqual([['0:0:0', false], ['1:0:0', false]]);
  expect(labels(document.singingVoices)).toEqual([['0:0:0', false]]);
  expect(labels(document.rhythmVoices)).toEqual([['0:0:0', true], ['0:0:1', true], ['1:0:0', false], ['2:0:1', false]]);
});

it('scores a whole line within the selected part, keeping line identity for old questions and results', () => {
  const input = readFileSync(new URL('../../../browser-tests/fixtures/sight-singing-lines.musicxml', import.meta.url));
  const document = loadMelodyScore(input);
  const partsFor = (bar: number) => groupSingingParts(document.singingVoices.flatMap(voice => {
    const melody = buildMelody(document, voice, bar, bar);
    return typeof melody === 'string' ? [] : [{ voice, melody }];
  }), voice => voice.name);
  const parts = partsFor(0);
  expect(parts.map(part => [part.label, part.lines.length])).toEqual([['Tenor', 2], ['Alto', 1]]);
  const [tenor] = parts;
  const [long, short] = tenor.lines;
  expect(partsFor(1).map(part => [part.label, part.lines.length])).toEqual([['Tenor', 1], ['Alto', 1]]);
  expect(selectSingingPart(partsFor(1), short.voice.id)?.id).toBe(tenor.id);
  expect(selectSingingPart(parts, parts[1].lines[0].voice.id)).toBe(parts[1]);
  const savedAlto = JSON.stringify([tenor.id, 'Alto']);
  expect(preferredPracticePart(partsFor(1), savedAlto)?.id).toBe(parts[1].id);
  expect(preferredPracticePart([tenor], savedAlto)).toBeUndefined();
  expect(preferredPracticePart(parts, 'invalid')).toBeUndefined();
  expect(otherPartsPlayback(document, long.voice, long.melody, true).otherParts.flat().flatMap(targetPitches)).toEqual([65]);
  const withAnswer = (line: typeof long) => ({ ...line, answer: voicePlayback(document, line.voice, line.melody, 'answer') ?? [] });
  const candidates = [withAnswer(long), withAnswer(short)] as const;
  const take = (pitchAt: (time: number) => number | null, delay = 0) =>
    Array.from({ length: 200 }, (_, index) => ({ time: index / 100 + delay, midi: pitchAt(index / 100) }));
  for (const midi of [60, 64]) {
    const result = reviewSingingPart(candidates, take(() => midi), 0);
    expect(result.line.voice.id).toBe(long.voice.id);
    expect(result.score).toMatchObject({ percent: 100, writtenOctave: true });
    expect(result.review[0].target).toBe(midi);
  }
  const shortLine = (time: number) => time < .5 ? 67 : time < 1 ? null : time < 1.5 ? 59 : 69;
  const aligned = reviewSingingPart(candidates, take(shortLine, .26), .26);
  expect(aligned.line.voice.id).toBe(short.voice.id);
  expect(aligned.score).toMatchObject({ percent: 100, writtenOctave: true });
  expect(reviewSingingPart(candidates, take(shortLine, .26), 0).score.percent).toBeLessThan(100);
  expect(reviewSingingPart(candidates, take(() => 65), 0).score.percent).toBe(0);
  expect(reviewSingingPart(candidates, take(time => time < 1.5 ? 60 : 69), 0).score.percent).toBeLessThan(100);
  // Singing the other line during a rest does not add a target or break a perfect take.
  const throughRest = take(time => shortLine(time) ?? 60);
  for (const lines of [candidates, [candidates[1]] as const]) {
    const result = reviewSingingPart(lines, throughRest, 0);
    expect(result.line.voice.id).toBe(short.voice.id);
    expect(result.score).toEqual(aligned.score);
    expect(result.badge).toBe(5);
    expect(alignSingingTake(lines, throughRest, 0)).toMatchObject({ kind: 'aligned', delay: 0, review: { score: aligned.score } });
  }
  const vibrato = take(time => 60 + .65 * Math.sin(10 * Math.PI * time));
  expect(reviewSingingPart(candidates, vibrato, 0).score.percent).toBe(100);
  const sharp = reviewSingingPart(candidates, take(time => time < .5 ? 67.25 : shortLine(time)), 0);
  expect(sharp.line.voice.id).toBe(short.voice.id);
  expect(sharp.review[0]).toMatchObject({ target: 67, cents: 25, status: 'sharp', octave: 0 });
});

it('plays the first scored note’s before-beat grace in a cropped answer while omitting the ordinary lead-in note', () => {
  const meter = '<attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>';
  const document = loadMelodyScore(bytes(`<score-partwise version="4.0">
<part-list><score-part id="S"><part-name>Soprano</part-name></score-part><score-part id="P"><part-name>Piano</part-name></score-part></part-list>
<part id="S"><measure number="1">${meter}<direction><sound tempo="120"/></direction>
${note('C')}${ornament('D', 'yes')}${note('G')}</measure></part>
<part id="P"><measure number="1">${meter}${note('E')}${note('A')}</measure></part></score-partwise>`));
  const [soprano, piano] = document.voices;
  const melody = buildMelody(document, soprano, 0, 0, { firstBeat: 2 }) as Melody;
  expect(melody.leadIn).toBe(.5);
  expect(voicePlayback(document, soprano, melody, 'answer')).toEqual([
    { midi: 62, start: .4375, end: .5 }, { midi: 67, start: .5, end: 1 },
  ]);
  expect(voicePlayback(document, piano, melody)).toEqual([
    { midi: 64, start: 0, end: .5 }, { midi: 69, start: .5, end: 1 },
  ]);
  const targets = melody.notes.filter(note => note.start >= melody.leadIn);
  expect(targets.map(note => note.midi)).toEqual([67]);
  const direct = Array.from({ length: 100 }, (_, index) => ({
    time: index / 100, midi: index < 50 ? null : 67,
  }));
  expect(takeScore(assessNotes(targets, direct))).toMatchObject({ total: 1, matched: 1, percent: 100 });
});

it('focuses a voice on a shared staff without changing the challenge timeline', () => {
  const secondVoice = `<backup><duration>2</duration></backup>` + ['E', 'F'].map(step =>
    `<note>${pitch(step)}<duration>1</duration><voice>2</voice><type>quarter</type>` +
    `<lyric><text>${step === 'E' ? 'Sing' : 'on'}</text></lyric></note>`).join('');
  const document = loadMelodyScore(bytes(xml.replace(`${note('C', 'stop')}</measure>`, `${note('C', 'stop')}${secondVoice}</measure>`)));
  const part = document.voices.find(voice => voice.track === 0 && voice.voice === 1)!;
  const source = document.score.tracks[0].staves[0].bars[1];
  const full = notationScore(document.score, part, true, 1, 2);
  const context = full.score.tracks[0].staves[0].bars[1].voices[0].beats[0];
  expect(context.style?.colors.get(model.BeatSubElement.StandardNotationBeams)?.a).toBe(133);
  expect(context.style?.colors.get(model.BeatSubElement.StandardNotationFlags)?.a).toBe(133);
  expect(full.score.tracks[0].staves[0].bars[1].voices[1].beats[0].style).toBeUndefined();

  const before = buildMelody(document, part, 1, 2);
  const focused = notationScore(document.score, part, false, 1, 2);
  expect(focused.tracks).toEqual([0]);
  const staff = focused.score.tracks[0].staves[0];
  expect(staff.bars.every(bar => bar.voices.length === 1)).toBe(true);
  expect(staff.bars[1].voices[0].beats.map(beat => [beat.index, beat.notes[0].realValue, beat.lyrics?.[0]])).toEqual([
    [0, 64, 'Sing'], [1, 65, 'on'],
  ]);
  expect(source.voices).toHaveLength(2);
  expect(source.voices[0].beats[0].style).toBeUndefined();
  expect(buildMelody(document, part, 1, 2)).toEqual(before);
});

it('uses the same assessment across a barline, with the selected repeat and clip boundaries', () => {
  const tied = xml.replace(note('C', 'start'), note('E')).replace(note('C', 'stop'), note('C', 'start'))
    .replace('<note><rest/><duration>1</duration><type>quarter</type></note>', note('C', 'stop'));
  const { document, melody } = melodyOf(tied);
  const feedback: NotationFeedback[] = [
    { bar: 1, beatIndex: 1, visit: 1, midi: 60, status: 'inTune', cents: 0 },
    { bar: 1, beatIndex: 1, visit: 3, midi: 60, status: 'wrongNote', cents: 200 },
  ];
  expect(melody.notes.filter(note => note.midi === 60).map(note => note.visit)).toEqual([1, 3]);
  expect(notationFeedbackAtVisit(melody, feedback, 2).get('2:0')).toMatchObject({ visit: 1, status: 'inTune', continuation: [60] });
  expect(notationFeedbackAtVisit(melody, feedback, 3).get('2:0')).toMatchObject({ visit: 3, status: 'wrongNote', continuation: [60] });
  const voice = document.voices[0];
  const startsInTie = buildMelody(document, voice, 2, 4, { lastBeat: 1 }) as Melody;
  expect(notationFeedbackAtVisit(startsInTie, feedback.slice(1), 2).has('2:0')).toBe(false);
  const stopsBeforeTie = buildMelody(document, voice, 0, 1, { lastBeat: 2 }) as Melody;
  expect(notationFeedbackAtVisit(stopsBeforeTie, feedback.slice(0, 1), 1).has('2:0')).toBe(false);
});

it('renders the XML choir preset and sustains overlapping unisons on the score clock', () => {
  const font = readFileSync(new URL('./soundfont/sonivox.sf2', import.meta.resolve('@coderline/alphatab')));
  const sampleRate = 48000;
  const note = { midi: 69, bar: 0, visit: 0 };
  const voices = [[{ ...note, start: .25, end: .6 }], [{ ...note, start: .5, end: 1 }]];
  const backing = createChoirBacking(voices, 1.1, font, sampleRate);
  const reference = new midi.MidiFile();
  reference.division = 1000;
  const handler = new midi.AlphaSynthMidiFileHandler(reference);
  handler.addTempo(0, 60);
  handler.addControlChange(0, 0, 0, midi.ControllerType.BankSelectCoarse, TONE_PROFILES.choir.bank);
  handler.addProgramChange(0, 0, 0, TONE_PROFILES.choir.program);
  handler.addNote(0, 250, 750, 69, 80, 0);
  handler.finishTrack(0, 1100);
  const choir = exportPracticeAudio(reference, font, sampleRate, .75 / Math.sqrt(2));
  for (let part = 0; part < 2; part++) {
    const actual = backing.render(500)!.samples;
    expect(Buffer.from(actual.buffer, actual.byteOffset, actual.byteLength)).toEqual(
      Buffer.from(choir.render(500)!.samples.buffer),
    );
    if (part === 0) expect(actual.subarray(0, sampleRate / 3).every(sample => sample === 0)).toBe(true);
    expect(actual.some(sample => Math.abs(sample) > .005)).toBe(true);
  }
});

it('projects sung pitches through diatonic staff steps anchored to the written notehead', () => {
  const c = { y: 100, stepSize: 5, step: 28, writtenMidi: 60, signature: 0 };
  const e = { ...c, step: 30, writtenMidi: 64 };
  expect(staffPitchY(c, 0)).toBe(100);
  expect(staffPitchY(c, 1)).toBe(97.5); // C to D spans two semitones.
  expect(staffPitchY(e, 1)).toBe(95); // E to F spans one semitone.
  expect(staffPitchY(c, -1)).toBe(105); // C to B spans the octave boundary.
  const cSharp = { ...c, writtenMidi: 61, signature: 2 };
  expect(staffPitchY(cSharp, 0)).toBe(100);
  expect(staffPitchY(cSharp, .4)).toBe(98);
  expect(staffPitchY(cSharp, -.4)).toBe(101);
});

it('keeps the written key changes on the selected playback and speed timeline', () => {
  const changing = xml
    .replace('<divisions>1</divisions><time>', '<divisions>1</divisions><key><fifths>1</fifths></key><time>')
    .replace(note('C', 'stop'), `<attributes><key><fifths>-1</fifths><mode>minor</mode></key></attributes>${note('C', 'stop')}`);
  const { melody } = melodyOf(changing);
  expect(melody.keyChanges).toEqual([
    { start: 0, signature: 1, tonic: 7 }, { start: 1, signature: -1, tonic: 2 },
    { start: 4, signature: 1, tonic: 7 }, { start: 5, signature: -1, tonic: 2 },
  ]);
  expect(melodyAtSpeed(melody, .5).keyChanges.map(key => key.start)).toEqual([0, 2, 8, 10]);
  const [g, f] = melody.keyChanges.map(key => keyPitchClasses(key.signature));
  expect([g.has(6), g.has(5), g.has(10), f.has(6), f.has(5), f.has(10)]).toEqual([true, false, false, false, true, true]);
});

it('breaks pitch lines at missing readings or note jumps and keeps the written octave guide separate', () => {
  expect(pitchFramesConnect({ time: 0, midi: 55 }, { time: .002, midi: null })).toBe(false);
  expect(pitchFramesConnect({ time: 0, midi: 55 }, { time: .002, midi: 67 })).toBe(false);
  expect(pitchFramesConnect({ time: 0, midi: 55 }, { time: .002, midi: 55.1 })).toBe(true);
  expect(octaveGuides([79], 33, 91)).toEqual([43, 55, 67, 91]); // G2–G6, excluding written G5.
  expect(octaveGuides([67, 79], 43, 81)).toEqual([43, 55]);
});

it('publishes fast short-window readings, then revises the same center as more audio arrives', () => {
  const rate = 48000;
  const track = createLivePitch(rate, 5000);
  const futureSilence = createLivePitch(rate, 5000);
  const prefix = 8736;
  let phase = 0;
  const pcm = Float32Array.from({ length: 9600 }, (_, i) => {
    const midi = 55 + 19 * Math.max(0, Math.min(1, (i / rate - .1) / .08));
    phase += 2 * Math.PI * frequency(midi) / rate;
    return .17 * (Math.sin(phase) + .5 * Math.sin(phase * 2 + .4) + .2 * Math.sin(phase * 3 + .8));
  });
  for (let i = 0; i < prefix; i += 192) {
    const next = pcm.subarray(i, Math.min(prefix, i + 192));
    track.append(next);
    futureSilence.append(next);
    expect(futureSilence.current('all')).toEqual(track.current('all'));
  }
  const center = 8576 / rate;
  const point = () => track.frames('all').find(frame => frame.time === center);
  expect(point()).toMatchObject({ rank: .5 });
  expect(point()?.midi).toBeCloseTo(73.66, 1);
  expect(futureSilence.frames('all')).toEqual(track.frames('all'));
  const initial = point();

  track.append(pcm.subarray(prefix));
  futureSilence.append(new Float32Array(pcm.length - prefix));
  expect(point()).toMatchObject({ time: center, rank: 2 });
  expect(futureSilence.frames('all').find(frame => frame.time === center)).toEqual(initial);
  expect(track.frames('all').filter(frame => frame.time === center)).toHaveLength(1);
});

it.each([44100, 48000])('stays sample-aligned and keeps an absent reading explicit at %i Hz', rate => {
  const track = createLivePitch(rate, 5000, 960);
  const input = new Float32Array(3072);
  for (let i = 0; i < input.length; i += 211) track.append(input.subarray(i, i + 211));
  expect(track.frames('all')[0]).toMatchObject({ time: (32 - 960) / rate, midi: null });
  expect(track.frames('clear').every(frame => frame.midi === null)).toBe(true);
  expect(track.frames('all')[1].time - track.frames('all')[0].time).toBeCloseTo(96 / rate, 10);
  expect(track.finalTime('all')).toBe((3072 - 1024 - 960) / rate);
});

it('keeps soft onsets and fast glides on the same centers while removing unsupported readings in a rest', () => {
  const rate = 48000;
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  const track = createLivePitch(rate, 5000);
  let phase = 0;
  const input = Float32Array.from({ length: rate * 1.45 }, (_, index) => {
    const time = index / rate;
    const midi = time >= .58 && time < .89 ? 55 + 19 * clamp((time - .67) / .045) : time > 1 ? 83 : 64;
    phase += 2 * Math.PI * frequency(midi) / rate;
    const onset = .013 * clamp((time - .18) / .028) * clamp((.46 - time) / .018);
    const slide = .16 * clamp((time - .625) / .007) * clamp((.88 - time) / .009);
    const stray = time >= 1.19 && time < 1.196 ? .14 : 0;
    return (onset + slide + stray) * (Math.sin(phase) + .42 * Math.sin(2 * phase + .4) + .17 * Math.sin(3 * phase + .8));
  });
  for (let i = 0; i < input.length; i += 384) track.append(input.subarray(i, i + 384));
  const readings = (mode: 'all' | 'clear', start: number, stop: number) =>
    track.frames(mode).filter(({ time, midi }) => time >= start && time < stop && midi !== null);
  for (const [start, stop, count] of [[.18, .26, 40], [.67, .715, 19]]) {
    const all = readings('all', start, stop);
    expect(all).toHaveLength(count);
    expect(readings('clear', start, stop)).toEqual(all);
  }
  expect(readings('all', 1.1, 1.3)).toHaveLength(2);
  expect(readings('clear', 1.1, 1.3)).toHaveLength(0);
  expect(track.frames('clear').map(frame => frame.time)).toEqual(track.frames('all').map(frame => frame.time));
});

it('accepts a compressed MusicXML attachment using the existing importer', () => {
  const compressed = zipSync({
    'META-INF/container.xml': bytes('<container><rootfiles><rootfile full-path="music.xml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>'),
    'music.xml': bytes(xml),
  });
  expect(melodyOf(compressed).melody).toEqual(melodyOf(xml).melody);
});

describe('pitch and feedback', () => {
  const sampleRate = 48000;
  const tone = (midi: number) => Float32Array.from({ length: pitchWindowSize }, (_, i) => .25 * Math.sin(2 * Math.PI * i * frequency(midi) / sampleRate));
  const read = createPitchReader(sampleRate);
  const notes = melodyOf().melody.notes;
  it('detects pitch locally and leaves silence unvoiced', () => {
    expect(read(tone(69))).toBeCloseTo(69, 2);
    expect(read(tone(57.38))).toBeCloseTo(57.38, 2);
    const silence = read(new Float32Array(pitchWindowSize));
    expect(silence).toBeNull();
    const frames = notes.map(note => ({ time: (note.start + note.end) / 2, midi: silence }));
    expect(assessNotes(notes, frames).map(row => row.status)).toEqual(notes.map(() => 'missed'));
  });
  it('includes C8 and its sharp tolerance, with a wider monitor range', () => {
    const readWide = createPitchReader(sampleRate, 5000);
    expect(read(tone(91))).toBeCloseTo(91, 1);
    expect(read(tone(108))).toBeCloseTo(108, 1);
    expect(read(tone(108.4))).toBeCloseTo(108.4, 1);
    expect(read(tone(109))).toBeNull();
    expect(readWide(tone(108))).toBeCloseTo(108, 1);
    expect(readWide(tone(111))).toBeCloseTo(111, 1);
    expect(readWide(tone(112))).toBeNull();
  });
  it('counts detuned notes as correct and averages their partial credit with misses', () => {
    const targets = Array.from({ length: 7 }, (_, index) => ({ midi: 60, start: index, end: index + 1, bar: 0, visit: 0 }));
    const frames = [60.15, 59.65, 60.499, 59.5, 60.51, null].map((midi, index) => ({ midi, time: index + .5 }));
    const review = assessNotes(targets, frames);
    expect(review.map(row => row.status)).toEqual(['inTune', 'flat', 'sharp', 'flat', 'wrongNote', 'missed', 'insufficientData']);
    expect(review.map(row => takeScore([row]).percent)).toEqual([100, 71.43, 50.14, 50, 0, 0, null]);
    expect(takeScore(review)).toEqual({ total: 6, matched: 4, perfect: false, writtenOctave: false, percent: 45.26 });
    expect(takeScore(review.slice(0, 2))).toEqual({ total: 2, matched: 2, perfect: true, writtenOctave: true, percent: 85.71 });
    expect(takeScore([review[0], review[6]])).toMatchObject({ matched: 1, perfect: false, writtenOctave: false });
    const octaveTakes = [[60, 48], [72, 72], [48, 48]];
    for (const pitches of octaveTakes) {
      const notes = assessNotes(targets.slice(0, 2), pitches.map((midi, index) => ({ midi, time: index + .5 })));
      expect(takeScore(notes)).toMatchObject({ matched: 2, perfect: true, writtenOctave: false, percent: 100 });
    }
    const writtenChordTone = assessNotes([{ ...targets[0], chord: [60, 72] }], [{ midi: 72, time: .5 }]);
    expect(takeScore(writtenChordTone)).toMatchObject({ perfect: true, writtenOctave: true });
    expect([15.4, -35.5, -.1].map(formatCents)).toEqual(['+15', '-36', '0']);
    const nearBoundary = assessNotes(targets.slice(0, 2), [{ midi: 60.48, time: .5 }, { midi: 59.51, time: 1.5 }]);
    expect(nearBoundary.map(row => takeScore([row]).percent)).toEqual([52.86, 51.43]);
    const boundary = assessNotes(targets.slice(0, 4), [60.5, 59.5, 60.325, 59.499].map((midi, index) => ({ midi, time: index + .5 })));
    expect(boundary.map(row => takeScore([row]).percent)).toEqual([50, 50, 75, 0]);
    expect(takeScore(boundary.slice(0, 2))).toMatchObject({ percent: 50, matched: 2, perfect: true });
  });
  it('folds octave jumps before taking the median', () => {
    const note = { midi: 60, start: 0, end: 1, bar: 0, visit: 0 };
    const assess = (pitches: number[]) => assessNotes([note], pitches.map((midi, index) => ({ time: .2 + index * .1, midi })))[0];
    const jumping = assess([60, 72, 60, 72]);
    expect(jumping).toMatchObject({ cents: 0, octave: 0, sung: 60, status: 'inTune' });
    expect(takeScore([jumping])).toMatchObject({ percent: 100, writtenOctave: true });
    expect(assess([71.9, 72.1, 71.9, 72.1])).toMatchObject({ cents: 0, octave: 1, sung: 72, status: 'inTune' });
    expect(assess([60, 60, 72, 60])).toMatchObject({ cents: 0, octave: 0, sung: 60, status: 'inTune' });
    expect(assess([60.1, 71.9])).toMatchObject({ cents: 0, octave: 0, status: 'inTune' });
    const seam = assess([65.9, 54.1]);
    expect(seam.status).toBe('wrongNote');
    expect(Math.abs(seam.cents!)).toBe(600);
    const opposed = assess([60, 66]);
    expect(opposed).toMatchObject({ cents: null, octave: null, status: 'wrongNote' });
    expect(takeScore([opposed])).toMatchObject({ total: 1, matched: 0, percent: 0 });
  });
  it.each([
    { case: 'exactly half in the written octave', pitches: [60, 60, 60, 60, 60, 72, 72, 72, 72, 72], sung: 60, octave: 0 },
    { case: 'exactly half of the voiced frames in the written octave', pitches: [60, null, 60, 60, 60, 60, 72, 72, null, 72, 72, 72], sung: 60, octave: 0 },
    { case: 'less than half in the written octave', pitches: [60, 60, 60, 60, 72, 72, 72, 72, 72, 72], sung: 72, octave: 1 },
    { case: 'a tie between two nonoriginal octaves', pitches: [48, 48, 48, 48, 48, 72, 72, 72, 72, 72], sung: null, octave: null },
  ])('keeps the same register for either frame order with $case', ({ pitches, sung, octave }) => {
    const note = { midi: 60, start: 0, end: 1, bar: 0, visit: 0 };
    for (const readings of [pitches, [...pitches].reverse()]) {
      const [review] = assessNotes([note], readings.map((midi, index) => ({ time: .1 + index * .05, midi })));
      expect(review).toMatchObject({ target: 60, cents: 0, octave, sung, status: 'inTune' });
      expect(takeScore([review])).toMatchObject({ percent: 100, writtenOctave: octave === 0 });
    }
  });
  it('matches a single chord tone after folding rather than gathering different chord tones', () => {
    const note = { midi: 60, chord: [60, 64], start: 0, end: 1, bar: 0, visit: 0 };
    const assess = (pitches: number[]) => assessNotes([note], pitches.map((midi, index) => ({ time: .2 + index * .1, midi })))[0];
    expect(assess([64, 76])).toMatchObject({ target: 64, octave: 0, sung: 64, cents: 0, status: 'inTune' });
    expect(assess([60, 64, 72, 76])).toMatchObject({ status: 'wrongNote' });
  });
  it('prefers the written chord octave closest to the main target and breaks equidistant ties consistently', () => {
    const note = { midi: 60, chord: [48, 60, 72], start: 0, end: 1, bar: 0, visit: 0 };
    for (const [first, second, target, cents] of [[72, 60, 60, 0], [60, 72, 60, 0], [72.1, 48.1, 48, 10], [48.1, 72.1, 48, 10]]) {
      const [review] = assessNotes([note], [{ time: .3, midi: first }, { time: .5, midi: second }]);
      expect(review).toMatchObject({ target, octave: 0, cents, status: 'inTune' });
      expect(review.sung).toBeCloseTo(target + cents / 100);
    }
  });
  it('awards only evidenced achievement badges even when the visible score rounds to 100', () => {
    const target = (index: number) => ({ midi: 60, start: index, end: index + 1, bar: 0, visit: 0 });
    const from = (pitches: (number | null | undefined)[]) => {
      const review = assessNotes(pitches.map((_, index) => target(index)), pitches.flatMap((midi, index) =>
        midi === undefined ? [] : [{ time: index + .5, midi }]));
      const score = takeScore(review);
      return { score, badge: sightSingingExtraBadge(review, score) };
    };
    expect(from([60, 60]).badge).toBe(5);
    expect(from([60, 72]).badge).toBe(4);
    expect(from([60, 60, undefined]).badge).toBeUndefined();
    expect(from([60, 60, undefined]).score.percent).toBe(100);
    expect(from(Array.from({ length: 100 }, (_, index) => index === 0 ? 60.151 : 60))).toMatchObject({
      score: { percent: 100, perfect: true, writtenOctave: true }, badge: undefined,
    });
    expect(from([...Array<number>(19).fill(60), null]).badge).toBe(1);
    expect(from([...Array<number>(18).fill(60), null, null]).badge).toBeUndefined();
    expect(from([undefined]).badge).toBeUndefined();
  });
  it('distinguishes missing frames from sampled silence in consecutive thirty-second notes', () => {
    const pitches = [60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65];
    const secondsPerNote = 60 / 120 / 8;
    const shortNotes = pitches.map((midi, index) => ({
      midi, start: index * secondsPerNote, end: (index + 1) * secondsPerNote, bar: 0, visit: 0,
    }));
    const hop = 2048; // Keep the former sparse cadence as an explicit control.
    for (const [rate, unscored] of [[48000, [7, 9]], [44100, [9, 12]]] as const) {
      const frames = [];
      for (let sample = hop; sample < 2 * rate; sample += hop) {
        const time = sample / rate;
        frames.push({ time, midi: pitches[Math.floor(time / secondsPerNote)] ?? null });
      }
      const review = assessNotes(shortNotes, frames);
      expect(review.map(row => row.status)).toEqual(pitches.map((_, index) =>
        unscored.some(number => number === index + 1) ? 'insufficientData' : 'inTune'));
      for (const number of unscored) {
        expect(review[number - 1]).toMatchObject({ sung: null, cents: null });
      }
      const sampledSilence = [{ ...frames[0], midi: null }, ...frames.slice(1)];
      expect(assessNotes(shortNotes, sampledSilence)[0].status).toBe('missed');
      const denseFrames = Array.from({ length: Math.floor(2 * rate / (pitchWindowSize / 2)) }, (_, index) => {
        const time = (index + 1) * (pitchWindowSize / 2) / rate;
        return { time, midi: pitches[Math.floor(time / secondsPerNote)] ?? null };
      });
      expect(assessNotes(shortNotes, denseFrames).map(row => row.status)).toEqual(pitches.map(() => 'inTune'));
    }
  });
  it('distinguishes a sharp note, a wrong note and a missed note', () => {
    const result = assessNotes(notes, [
      { time: .2, midi: 69.35 }, { time: .3, midi: 69.35 },
      { time: 1, midi: 61 }, { time: 1.5, midi: 61 },
      { time: 3.4, midi: null }, { time: 4.5, midi: 60 },
    ]);
    expect(result.slice(0, 3).map(({ status, cents }) => ({ status, cents }))).toEqual([
      { status: 'sharp', cents: 35 }, { status: 'wrongNote', cents: 100 }, { status: 'missed', cents: null },
    ]);
  });
  it('matches chord tones across octaves while retaining cents and the sung register', () => {
    const chord = [{ midi: 60, chord: [60, 64], start: 0, end: 1, bar: 0, visit: 0 }];
    for (const [midi, target, octave, cents, status] of [
      [52, 64, -1, 0, 'inTune'], [76.32, 64, 1, 32, 'sharp'], [51.58, 64, -1, -42, 'flat'], [55, 64, -1, 300, 'wrongNote'],
      [40, 64, -2, 0, 'inTune'],
    ]) {
      expect(assessNotes(chord, [{ time: .5, midi: Number(midi) }])[0]).toMatchObject({ sung: midi, target, octave, cents, status });
    }
    const review = assessNotes(notes.slice(0, 2), [{ time: .25, midi: 57 }, { time: 1, midi: 72 }]);
    expect(review.map(row => row.status)).toEqual(['inTune', 'inTune']);
  });
});

it('renders distinct native XML metronome samples for primary, secondary and weak beats', () => {
  const soundfont = new URL('./soundfont/sonivox.sf2', import.meta.resolve('@coderline/alphatab'));
  const [weak, secondary, strong] = renderPracticeClicks(readFileSync(soundfont));
  const peak = (samples: Float32Array) => samples.reduce((value, sample) => Math.max(value, Math.abs(sample)), 0);
  expect([weak, secondary, strong].every(samples => samples.every(Number.isFinite))).toBe(true);
  expect(peak(weak)).toBeGreaterThan(.01);
  expect(peak(secondary)).toBeGreaterThan(peak(weak));
  expect(peak(strong)).toBeGreaterThan(peak(secondary));
});

it('counts on input samples and captures exactly the selected duration without count-in samples', () => {
  type Packet = { count?: number; samples?: Float32Array; done?: boolean };
  const messages: Packet[] = [];
  let create: new (options: { processorOptions: { beatFrames: number; beats: number; durationFrames: number; chunkFrames: number; startFrame?: number } }) => {
    process(inputs: Float32Array[][]): boolean;
    port: { onmessage(message: { data: { finishAt: number } }): void };
  };
  runInNewContext(readFileSync(new URL('./capture-processor.js', import.meta.url), 'utf8'), {
    currentFrame: 80,
    AudioWorkletProcessor: class { port = { postMessage: (message: Packet) => messages.push(message) }; },
    registerProcessor: (_name: string, implementation: typeof create) => { create = implementation; },
  });
  const processor = new create!({ processorOptions: { beatFrames: 100, beats: 2, durationFrames: 2051, chunkFrames: pitchWindowSize / 2 } });
  expect(processor.process([])).toBe(true);
  expect(processor.process([[new Float32Array(2255).map((_, i) => i)]])).toBe(false);
  expect(messages.slice(0, 2)).toEqual([{ count: 2 }, { count: 1 }]);
  expect(messages[2].samples?.length).toBe(1024);
  expect(messages[2].samples?.[0]).toBe(200);
  expect(messages[3].samples?.[0]).toBe(1224);
  expect(Array.from(messages[4].samples ?? [])).toEqual([2248, 2249, 2250]);
  expect(messages[4].done).toBe(true);
  messages.length = 0;
  const accompanied = new create!({ processorOptions: { beatFrames: 4, beats: 1, durationFrames: 3, chunkFrames: 8, startFrame: 84 } });
  expect(accompanied.process([[Float32Array.from({ length: 12 }, (_, i) => i)]])).toBe(false);
  expect(messages[0]).toEqual({ count: 1 });
  expect(Array.from(messages[1].samples ?? [])).toEqual([8, 9, 10]);

  // After a finish request, drain only the calibrated tail, including the partial chunk.
  messages.length = 0;
  const early = new create!({ processorOptions: { beatFrames: 0, beats: 0, durationFrames: 20, chunkFrames: 4 } });
  expect(early.process([[Float32Array.of(1, 2, 3)]])).toBe(true);
  early.port.onmessage({ data: { finishAt: 6 } });
  expect(early.process([[Float32Array.of(4, 5, 6, 7, 8)]])).toBe(false);
  expect(messages.flatMap(packet => Array.from(packet.samples ?? []))).toEqual([1, 2, 3, 4, 5, 6]);
  expect(messages.map(packet => packet.done)).toEqual([false, true]);
});

it('crops inclusive beats on each expanded visit and never attacks a tie carried in from before the crop', () => {
  const { document, melody } = melodyOf();
  const { voices } = document;
  expect(buildMelody(document, voices[0], 0, 4, { firstBeat: null, lastBeat: null })).toEqual(melody);
  expect(buildMelody(document, voices[0], 0, 0, { firstBeat: 2 })).toBe('noMelody');
  expect(buildMelody(document, voices[0], 1, 1, { firstBeat: 2, lastBeat: 1 })).toBe('noMelody');

  const throughFirstBeat = buildMelody(document, voices[0], 3, 3, { lastBeat: 1 }) as Melody;
  expect(throughFirstBeat.notes).toEqual([{ midi: 60, start: 0, end: throughFirstBeat.duration, visit: 3, bar: 1, beatIndex: 0 }]);
  expect(throughFirstBeat.clicks).toEqual([{ time: 0, accent: 2 }]);
  expect(throughFirstBeat.measures[0].clip).toEqual({ from: 0, until: 960, duration: 1920 });
  const carryIn = buildMelody(document, voices[0], 1, 2, { firstBeat: 2 }) as Melody;
  expect(carryIn.leadIn).toBe(.5);
  expect(carryIn.notes).toEqual([
    { midi: 60, start: 0, end: 1.5, visit: 1, bar: 1, beatIndex: 0 },
    { midi: 67, start: 2.5, end: 3.5, visit: 2, bar: 2, beatIndex: 1 },
  ]);
  expect(carryIn.clicks.slice(0, 2)).toEqual([{ time: 0, accent: 2 }, { time: .5, accent: 0 }]);
  expect(carryIn.tempoMarks).toEqual([{ start: 0, bpm: 120 }, { start: .5, bpm: 60 }]);
  const alto = buildMelody(document, voices[1], 1, 2, { firstBeat: 2 }) as Melody;
  expect(alto).toMatchObject({ duration: 3.5, leadIn: .5, notes: [
    { midi: 65, start: 0, end: .5 }, { midi: 64, start: .5, end: 1.5 },
    { midi: 65, start: 1.5, end: 2.5 }, { midi: 62, start: 2.5, end: 3.5 },
  ] });
  expect(melodyAtSpeed(carryIn, .5)).toMatchObject({ duration: 7, leadIn: 1, notes: [{ start: 0, end: 3 }, { start: 5, end: 7 }] });

  const sixteenth = (step: string) => `<note>${pitch(step)}<duration>1</duration><type>16th</type></note>`;
  const compound = loadMelodyScore(bytes(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Soprano</part-name></score-part></part-list>
    <part id="P1"><measure number="1"><attributes><divisions>4</divisions><time><beats>6</beats><beat-type>8</beat-type></time></attributes>
    <direction><sound tempo="120"/></direction>${'CDEFGACDEFGC'.split('').map(sixteenth).join('')}</measure></part></score-partwise>`));
  const firstEighthBeat = buildMelody(compound, compound.voices[0], 0, 0, { lastBeat: 1 }) as Melody;
  expect(firstEighthBeat.notes.map(({ midi, start, end }) => [midi, start, end])).toEqual([[60, 0, .125], [62, .125, .25]]);
  expect(firstEighthBeat.duration).toBe(.25);
});

it('estimates a repeatable acoustic delay but does not replace compensation with silence or inconsistent pulses', () => {
  const rate = 48000;
  const tone = calibrationTone(rate);
  const samples = new Float32Array(3.1 * rate);
  expect(estimateRecordingLatency(samples, tone, rate)).toBeNull();
  for (const time of calibrationTimes) samples.set(tone, Math.round((time + .187) * rate));
  expect(estimateRecordingLatency(samples, tone, rate)).toBe(187);
  expect(recordingOffsetFrames(rate, 187)).toBe(42576);
  samples.fill(0, 2 * rate);
  samples.set(tone, Math.round((calibrationTimes[2] + .104) * rate));
  expect(estimateRecordingLatency(samples, tone, rate)).toBeNull();
});
