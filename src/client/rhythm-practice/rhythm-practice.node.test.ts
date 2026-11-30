import { ACOUSTIC_PIANO } from '@same-page/player/timbre-profile';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createPracticePartAudio } from '../sight-singing/choir-backing';
import { loadMelodyScore, otherPartsPlayback, playbackNotesAtSpeed, selectedPartPlayback } from '../sight-singing/melody';
import { calibrationBeatMs, estimateCalibration, matchCalibrationTap } from './calibration';
import { rhythmReplayEvents, rhythmReplayNotes, rhythmReplaySamples } from './replay-sound';
import { acceptsRhythmTap, lockRhythmTiming, rhythmElapsed, scoreRhythm } from './scoring';
import { alignRhythmTake } from './take-alignment';
import { buildRhythmTimeline, rhythmVoices, type RhythmTimeline } from './timeline';

const note = (step: string, duration: number, type: string, flags = '') =>
  `<note>${flags}<pitch><step>${step}</step><octave>4</octave></pitch><duration>${duration}</duration><type>${type}</type></note>`;
const tied = (tie: 'start' | 'stop', duration: number, type: string) => note('C', duration, type)
  .replace('<type>', `<tie type="${tie}"/><type>`).replace('</note>', `<notations><tied type="${tie}"/></notations></note>`);
const rest = '<note><rest/><duration>2</duration><type>eighth</type></note>';
const attrs = '<attributes><divisions>4</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>';
const metre = '<attributes><time><beats>3</beats><beat-type>8</beat-type></time></attributes>';
const xml = `<score-partwise version="4.0">
<part-list><score-part id="S"><part-name>Soprano</part-name></score-part><score-part id="A"><part-name>Alto</part-name></score-part></part-list>
<part id="S"><measure number="0" implicit="yes">${attrs}<direction><sound tempo="120"/></direction>${note('A', 2, 'eighth')}</measure>
<measure number="1">${rest}${note('G', 1, '16th')}${note('B', 1, '16th', '<chord/>')}${note('A', 1, '16th')}${tied('start', 4, 'quarter')}</measure>
<measure number="2">${metre}<direction><sound tempo="60"/></direction>${tied('stop', 2, 'eighth')}${note('C', 2, 'eighth')}${rest}</measure></part>
<part id="A"><measure number="0" implicit="yes">${attrs}${note('E', 2, 'eighth')}</measure>
<measure number="1">${note('E', 8, 'half')}</measure>
<measure number="2">${metre}${note('A', 6, 'quarter').replace('</type>', '</type><dot/>')}</measure></part>
</score-partwise>`;

it('uses real pickup lengths, one attack per chord, selected lanes, tempo, meter and inclusive beat cuts', () => {
  const document = loadMelodyScore(new TextEncoder().encode(xml));
  const [soprano, alto] = rhythmVoices(document);
  const full = buildRhythmTimeline(document, soprano, 0, 2) as RhythmTimeline;
  expect(full.targets.map(({ time, visit }) => [time, visit])).toEqual([
    [0, 0], [.5, 1], [.625, 1], [.75, 1], [1.75, 2],
  ]);
  expect(full.measures.map(({ end }) => end)).toEqual([.25, 1.25, 2.75]);
  expect(full.clicks.map(({ time }) => time)).toEqual([0, .25, .75, 1.25, 1.75, 2.25]);
  expect([full.countBeats, full.countBeatSeconds]).toEqual([2, .5]);
  const other = buildRhythmTimeline(document, alto, 0, 2) as RhythmTimeline;
  expect(other.targets.map(({ time }) => time)).toEqual([0, .25, 1.25]);
  const cut = buildRhythmTimeline(document, soprano, 1, 2, { firstBeat: 2, lastBeat: 1 }) as RhythmTimeline;
  expect(cut.targets.map(({ time }) => time)).toEqual([0]);
  expect(cut.duration).toBe(1);
  expect(buildRhythmTimeline(document, soprano, 2, 2, { lastBeat: 1 })).toBe('noTargets');
  const later = buildRhythmTimeline(document, soprano, 2, 2, { firstBeat: 2 }) as RhythmTimeline;
  expect([later.countBeats, later.countBeatSeconds, later.denominator, later.bpm, later.targets[0].time]).toEqual([3, .5, 8, 60, 0]);
});

it('starts the other voice at the scored cut, clips its ending, and follows the attempt speed', () => {
  const document = loadMelodyScore(new TextEncoder().encode(xml));
  const [soprano] = rhythmVoices(document);
  const cut = buildRhythmTimeline(document, soprano, 1, 2, { firstBeat: 2, lastBeat: 1 }) as RhythmTimeline;
  const { otherParts, unavailable } = otherPartsPlayback(document, soprano, cut);
  expect(unavailable).toBe(false);
  expect(otherParts).toEqual([[{ midi: 64, start: 0, end: .5 }, { midi: 69, start: .5, end: 1 }]]);
  expect(playbackNotesAtSpeed(otherParts[0], .5)).toEqual([
    { midi: 64, start: 0, end: 1 }, { midi: 69, start: 1, end: 2 },
  ]);
});


it('uses the local denominator beat through tempo changes and mixed meters', () => {
  const document = loadMelodyScore(new TextEncoder().encode(xml.replace('tempo="60"', 'tempo="80"')));
  const [soprano] = rhythmVoices(document);
  const timeline = buildRhythmTimeline(document, soprano, 0, 2) as RhythmTimeline;
  expect(timeline.targets[0].beatSeconds).toBe(.5); // A quarter at 120 BPM.
  expect(timeline.targets.at(-1)?.beatSeconds).toBe(.375); // An eighth at 80 quarter-notes/minute.
});

it.each([1, .75])('keeps the beat anchors and inclusive hit boundary at speed %s', speed => {
  const beatSeconds = .5 / speed;
  const targets = [{ time: 0, beatSeconds }, { time: 1 / speed, beatSeconds }, { time: 2 / speed, beatSeconds }];
  const timing = lockRhythmTiming(speed, 2.5, targets);
  const result = scoreRhythm(targets, [
    targets[0].time + .01 * beatSeconds, targets[1].time - .1 * beatSeconds, targets[2].time + .101 * beatSeconds,
  ], timing);
  expect(result.targets.map(note => note.status)).toEqual(['onTime', 'onTime', 'late']);
  expect(result.targets[0].points).toBe(100);
  expect(result.targets[1].points).toBeCloseTo(50);
  expect(result.targets[2].points).toBeLessThan(50);
  expect(result.targets[1].errorMs).toBeCloseTo(-50 / speed);
});

it('keeps precise attacks in a dense passage and penalizes unmatched taps', () => {
  const targets = [0, .125, .25].map(time => ({ time, beatSeconds: .5 }));
  const timing = lockRhythmTiming(1, .5, targets);
  const dense = scoreRhythm(targets, [.123, .248, .46], timing);
  expect(dense.targets.map(note => note.status)).toEqual(['missed', 'onTime', 'onTime']);
  expect(dense.targets[0].errorMs).toBeNull();
  expect(dense.targets[1].tapTime).toBe(.123);
  expect(dense.counts.extra).toBe(1);
  expect(dense.points).toBe(50);
  expect(scoreRhythm(targets, [0, .125, .25], timing).points).toBe(100);
  expect(scoreRhythm(targets, [0, .03, .10, .125, .15, .25, .26, .31, .4], timing).points).toBeCloseTo(100 / 3, 2);
});

it('recomputes from the same taps and keeps the count-in out of the result', () => {
  const targets = [0, .5, 1].map(time => ({ time, beatSeconds: .5 }));
  const timing = lockRhythmTiming(1, 1.5, targets);
  const raw = [-.3, -.04, .03, .56, 1.03, 1.3];
  expect(rhythmElapsed(985, 1000)).toBe(-.015);
  expect(rhythmElapsed(performance.timeOrigin + 1000, 1000)).toBeCloseTo(0, 6);
  expect(acceptsRhythmTap(-.525, timing)).toBe(true);
  expect(acceptsRhythmTap(-.526, timing)).toBe(false);
  expect(acceptsRhythmTap(1.81, timing)).toBe(false);
  const initial = scoreRhythm(targets, raw, timing);
  const corrected = scoreRhythm(targets, raw, timing, 30);
  expect(initial.targets[0].errorMs).toBeCloseTo(30);
  expect(initial.targets[1].status).toBe('late');
  expect(corrected.targets[0].errorMs).toBeCloseTo(0);
  expect(corrected.targets[1].errorMs).toBeCloseTo(30);
  expect(corrected.counts).toMatchObject({ onTime: 3, extra: 1 });
  expect(corrected.points).toBeGreaterThan(initial.points);
  expect(raw).toEqual([-.3, -.04, .03, .56, 1.03, 1.3]);
});

it('scores an early opening attack with the ordinary window and ignores the count-in beats', () => {
  const targets = [0, .5].map(time => ({ time, beatSeconds: .5 }));
  const timing = lockRhythmTiming(1, 1, targets);
  const countIn = [-2, -1.5, -1, -.5];
  const early = scoreRhythm(targets, [...countIn, -.075, .5], timing);
  expect(early.targets[0]).toMatchObject({ status: 'early', errorMs: -75, errorBeats: -.15 });
  expect(early.targets[0].points).toBeCloseTo(42.857142857);
  expect(early.points).toBe(71.43);
  expect(early.counts).toMatchObject({ early: 1, onTime: 1, missed: 0, extra: 0 });
  const exact = scoreRhythm(targets, [...countIn, -.075, 0, .5], timing);
  expect(exact.points).toBe(100);
  expect(exact.taps.map(tap => tap.time)).toEqual([0, .5]);
});

it('does not use count-in input for an opening rest even if the delay shifts it within range', () => {
  const targets = [.125, .5].map(time => ({ time, beatSeconds: .5 }));
  const timing = lockRhythmTiming(1, 1, targets);
  expect(acceptsRhythmTap(-.025, timing)).toBe(false);
  const rest = scoreRhythm(targets, [-.025, .4], timing, -100);
  expect(rest.targets[0].status).toBe('missed');
  expect(rest.counts).toMatchObject({ onTime: 1, missed: 1, extra: 0 });
  expect(scoreRhythm(targets, [-.025, .025, .4], timing, -100).points).toBe(100);
});

it('uses corrected time for the error while keeping raw count-in input exclusive to the first target', () => {
  const targets = [0, .125].map(time => ({ time, beatSeconds: .5 }));
  const timing = lockRhythmTiming(1, .5, targets);
  const early = scoreRhythm(targets, [.025], timing, 100);
  expect(early.targets[0].status).toBe('early');
  expect(early.targets[0].errorMs).toBeCloseTo(-75);
  const late = scoreRhythm(targets, [-.025], timing, -100);
  expect(late.targets[0].status).toBe('late');
  expect(late.targets[0].errorMs).toBeCloseTo(75);
  expect(late.targets[1].status).toBe('missed');
  const noExtra = scoreRhythm(targets, [-.1, -.025], timing, -100);
  expect(noExtra.taps).toEqual([{ time: 0, status: 'onTime', targetIndex: 0 }]);
  expect(scoreRhythm(targets, [-.375], timing, -300).targets[0].errorMs).toBeCloseTo(-75);
});

it.each([-100, 100])('keeps the raw first attack for a %s ms delay correction', delay => {
  const targets = [0, .5].map(time => ({ time, beatSeconds: .5 }));
  const timing = lockRhythmTiming(1, 1, targets);
  const unrelatedCountIn = -.29;
  const firstAttack = delay / 1000;
  const raw = [unrelatedCountIn, firstAttack];
  expect(acceptsRhythmTap(unrelatedCountIn, timing)).toBe(true);
  expect(acceptsRhythmTap(firstAttack, timing)).toBe(true);

  const original = scoreRhythm(targets, raw, timing);
  expect(original.targets[0].points).toBeLessThan(100);
  expect(original.taps.map(tap => tap.time)).not.toContain(unrelatedCountIn);

  const corrected = scoreRhythm(targets, raw, timing, delay);
  expect(corrected.targets.map(note => [note.status, note.errorMs])).toEqual([['onTime', 0], ['missed', null]]);
  expect(corrected.taps).toEqual([{ time: 0, status: 'onTime', targetIndex: 0 }]);
  expect(raw).toEqual([unrelatedCountIn, firstAttack]);
});

it('preserves simultaneous and 15, 30 and 60 ms offsets in the 12 ms user-tap sample', () => {
  const rate = 48_000;
  const reference = rhythmReplaySamples(rate, true), tap = rhythmReplaySamples(rate, false);
  expect(reference.length / rate).toBe(.012);
  expect(tap).toHaveLength(reference.length);
  const rms = (samples: Float32Array) => Math.sqrt(samples.reduce((sum, value) => sum + value ** 2, 0) / samples.length);
  const crossings = (samples: Float32Array) => samples.reduce((count, value, i) => count + Number(i > 0 && samples[i - 1] <= 0 && value > 0), 0);
  expect(rms(reference)).toBeCloseTo(rms(tap), 5);
  expect(crossings(reference)).toBe(16);
  expect(crossings(tap)).toBe(27);
  const offsets = [-.03, 0, .015, .03, .06];
  const targets = offsets.map((_, i) => ({ time: i * .5 + .5, beatSeconds: .5 }));
  const score = scoreRhythm(targets, targets.map(({ time }, i) => time + offsets[i]), lockRhythmTiming(1, 3, targets));
  const events = rhythmReplayEvents(score, 0);
  expect(events.map(event => event.accent)).toEqual([0, 0, 0, 0, 0]);
  for (const [index, offset] of offsets.entries()) {
    expect(events[index].time - targets[index].time).toBeCloseTo(offset, 8);
  }
});

it('starts calibration on any beat, keeps the first input in each half-beat window and restarts across a gap', () => {
  const start = matchCalibrationTap(undefined, 4 * calibrationBeatMs + 325);
  expect(start).toEqual({ beat: 4, offsets: [325] });
  expect(matchCalibrationTap(start, 4 * calibrationBeatMs + 360)).toBeUndefined();
  const adjacent = matchCalibrationTap(start, 4 * calibrationBeatMs + 375);
  expect(adjacent).toEqual({ beat: 5, offsets: [325, -375] });
  expect(matchCalibrationTap(adjacent, 7 * calibrationBeatMs - 100)).toEqual({ beat: 7, offsets: [-100] });
  expect(matchCalibrationTap(undefined, -376)).toBeUndefined();
});

it('estimates a signed median from the middle ten, with a truthful rounded coverage count', () => {
  const raw = [12, 80, -10, 18, 22, 29, 32, 35, 37, 41, 48, 61, 140, 75, -22, 90];
  expect(estimateCalibration(raw)).toEqual({ ms: 36, radius: 18, within: 8, stable: true, outOfRange: false });
  expect(estimateCalibration(raw.map(offset => -offset))).toMatchObject({ ms: -36, radius: 18, within: 8 });
  expect(estimateCalibration(Array(16).fill(325))).toEqual({ ms: 325, radius: 0, within: 10, stable: true, outOfRange: true });
  expect(estimateCalibration(Array(16).fill(-300.2))).toMatchObject({ ms: -301, outOfRange: true });
  const tied = [0, 0, 0, 10.2, 8.4, 8.4, 2, 1, -1, -2, -8.4, -8.4, -8.4, 0, 0, 0];
  expect(estimateCalibration(tied)).toMatchObject({ ms: 0, radius: 9, within: 9 });
  expect(estimateCalibration(Array.from({ length: 16 }, (_, index) => index % 2 ? 100 : -100))).toMatchObject({ stable: false });
});

it.each([60, -60])('aligns a residual of %s ms after the locked 80 ms compensation and preserves an outlier', shift => {
  const targets = Array.from({ length: 8 }, (_, i) => ({ time: i * .5, beatSeconds: .5 }));
  const timing = lockRhythmTiming(1, 4, targets);
  const raw = targets.map(({ time }, i) => time + (80 + shift + (i === 4 ? 100 : 0)) / 1000);
  const original = scoreRhythm(targets, raw, timing, 80);
  const aligned = alignRhythmTake(targets, raw, timing, 80, original);
  expect(aligned).toMatchObject({ kind: 'aligned', shift, delay: 80 + shift, score: { counts: { onTime: 7, late: 1 } } });
  if (aligned.kind !== 'aligned') throw new Error('Expected alignment');
  expect(aligned.score).toEqual(scoreRhythm(targets, raw, timing, 80 + shift));
  expect(aligned.score.targets[4].errorMs).toBeCloseTo(100);
  expect(original.targets[0].errorMs).toBeCloseTo(shift);
});

it('rejects short, sparse, drifting and ambiguous alignment, and reports range without clipping', () => {
  const evaluate = (times: number[], offsets: number[], baseline = 80) => {
    const targets = times.map(time => ({ time, beatSeconds: .5 }));
    const timing = lockRhythmTiming(1, times.at(-1)! + .5, targets);
    const raw = offsets.map((offset, i) => times[i] + (baseline + offset) / 1000);
    return alignRhythmTake(targets, raw, timing, baseline, scoreRhythm(targets, raw, timing, baseline));
  };
  const grid = Array.from({ length: 8 }, (_, i) => i * .5);
  expect(evaluate(grid.slice(0, 5), Array(5).fill(60))).toEqual({ kind: 'unclear' });
  expect(evaluate(grid, Array(6).fill(60))).toEqual({ kind: 'unclear' });
  expect(evaluate(grid, [40, 46, 52, 58, 64, 70, 76, 82])).toEqual({ kind: 'unclear' });
  expect(evaluate(grid.map(time => time / 4), Array(8).fill(60))).toEqual({ kind: 'unclear' });
  expect(evaluate(grid, Array(8).fill(60), 250)).toEqual({ kind: 'outOfRange' });
  expect(evaluate(grid, Array(8).fill(-60), -250)).toEqual({ kind: 'outOfRange' });
  expect(evaluate(grid, Array(8).fill(0))).toEqual({ kind: 'unneeded' });
});

it('projects the chosen part and keeps piano pitches and rests when replayed alongside taps', () => {
  const flute = xml.replace('<part-name>Alto</part-name>', '<part-name>Alto</part-name>' +
    '<score-instrument id="A-I1"><instrument-name>Flute</instrument-name></score-instrument>' +
    '<midi-instrument id="A-I1"><midi-channel>2</midi-channel><midi-program>74</midi-program></midi-instrument>');
  const document = loadMelodyScore(new TextEncoder().encode(flute));
  const [soprano, alto] = rhythmVoices(document);
  expect(document.score.tracks[alto.track].playbackInfo.program).toBe(73);
  const cut = buildRhythmTimeline(document, soprano, 1, 2, { firstBeat: 2, lastBeat: 1 }) as RhythmTimeline;
  expect(selectedPartPlayback(document, soprano, cut)).toEqual([{ midi: 60, start: 0, end: 1 }]);
  expect(selectedPartPlayback(document, alto, cut)).toEqual([{ midi: 64, start: 0, end: .5 }, { midi: 69, start: .5, end: 1 }]);
  const notes = rhythmReplayNotes(playbackNotesAtSpeed(selectedPartPlayback(document, alto, cut)!, .5), -.075);
  expect(notes).toEqual([{ midi: 64, start: .075, end: 1.075 }, { midi: 69, start: 1.075, end: 2.075 }]);

  const rate = 48000;
  const font = readFileSync(new URL('./soundfont/sonivox.sf2', import.meta.resolve('@coderline/alphatab')));
  const part = [[{ midi: 64, start: .075, end: .40 }, { midi: 69, start: 1.075, end: 1.50 }]];
  const stream = createPracticePartAudio(part, 1.75, font, rate, ACOUSTIC_PIANO);
  const stereo: number[] = [];
  for (let chunk = stream.render(500); chunk; chunk = stream.render(500)) {
    for (const sample of chunk.samples) stereo.push(sample);
  }
  const samples = stereo.filter((_, index) => index % 2 === 0);
  const power = (offset: number, hz: number) => {
    let real = 0, imaginary = 0;
    const window = samples.slice(Math.round(offset * rate), Math.round((offset + .125) * rate));
    window.forEach((sample, index) => {
      const phase = Math.PI * 2 * hz * index / rate;
      real += sample * Math.cos(phase);
      imaginary += sample * Math.sin(phase);
    });
    return real ** 2 + imaginary ** 2;
  };
  expect(samples.slice(0, .06 * rate).every(sample => sample === 0)).toBe(true);
  expect(power(.14, 329.63)).toBeGreaterThan(power(.14, 440) * 4);
  expect(power(1.14, 440)).toBeGreaterThan(power(1.14, 329.63) * 4);
  expect(power(.85, 329.63)).toBeLessThan(power(.14, 329.63) * .04);

  const tap = rhythmReplaySamples(rate, false);
  for (const offset of [-.03, 0, .03]) {
    const start = Math.round((part[0][0].start + offset) * rate);
    const mixPeak = stereo.reduce((peak, sample, index) => {
      const tapIndex = Math.floor(index / 2) - start;
      return Math.max(peak, Math.abs(sample + (tap[tapIndex] ?? 0)));
    }, 0);
    expect(mixPeak).toBeLessThan(1);
  }
});
