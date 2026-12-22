import { ACOUSTIC_PIANO } from '@same-page/player/timbre-profile';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { createPracticePartAudio } from '../sight-singing/choir-backing';
import { loadMelodyScore, otherPartsPlayback, playbackNotesAtSpeed, selectedPartPlayback } from '../sight-singing/melody';
import { rhythmReplayEvents, rhythmReplayNotes, rhythmReplaySamples, scheduleRhythmReplayTaps } from './replay-sound';
import { acceptsRhythmTap, lockRhythmTiming, rhythmBadgeForScore, rhythmElapsed, scoreRhythm } from './scoring';
import { alignRhythmTake } from './take-alignment';
import { buildRhythmTimeline, type RhythmTimeline } from './timeline';

const note = (step: string, duration: number, type: string, flags = '') =>
  `<note>${flags}<pitch><step>${step}</step><octave>4</octave></pitch><duration>${duration}</duration><type>${type}</type></note>`;
const tied = (tie: 'start' | 'stop', duration: number, type: string) => note('C', duration, type)
  .replace('<type>', `<tie type="${tie}"/><type>`).replace('</note>', `<notations><tied type="${tie}"/></notations></note>`);
const rest = '<note><rest/><duration>2</duration><type>eighth</type></note>';
const attrs = '<attributes><divisions>4</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>';
const metre = '<attributes><time><beats>3</beats><beat-type>8</beat-type></time></attributes>';
const xml = `<score-partwise version="4.0">
<part-list><score-part id="S"><part-name>Soprano</part-name></score-part><score-part id="A"><part-name>Alto</part-name></score-part>
<score-part id="T"><part-name>Tenor</part-name></score-part></part-list>
<part id="S"><measure number="0" implicit="yes">${attrs}<direction><sound tempo="120"/></direction>${note('A', 2, 'eighth')}</measure>
<measure number="1">${rest}${note('G', 1, '16th')}${note('B', 1, '16th', '<chord/>')}${note('A', 1, '16th')}${tied('start', 4, 'quarter')}</measure>
<measure number="2">${metre}<direction><sound tempo="60"/></direction>${tied('stop', 2, 'eighth')}${note('C', 2, 'eighth')}${rest}</measure></part>
<part id="A"><measure number="0" implicit="yes">${attrs}${note('E', 2, 'eighth')}</measure>
<measure number="1">${note('E', 8, 'half')}</measure>
<measure number="2">${metre}${note('A', 6, 'quarter').replace('</type>', '</type><dot/>')}</measure></part>
<part id="T"><measure number="0" implicit="yes">${attrs}${note('C', 2, 'eighth')}</measure>
<measure number="1">${note('C', 4, 'quarter')}${note('D', 4, 'quarter')}</measure>
<measure number="2">${metre}${note('F', 2, 'eighth')}${note('F', 4, 'quarter')}</measure></part>
</score-partwise>`;

it('uses real pickup lengths, one attack per chord, selected lanes, tempo, meter and inclusive beat cuts', () => {
  const document = loadMelodyScore(new TextEncoder().encode(xml));
  const [soprano, alto] = document.rhythmVoices;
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

it('aligns both accompanying voices to the scored cut and tempo, and follows the attempt speed', () => {
  const document = loadMelodyScore(new TextEncoder().encode(xml));
  const [soprano] = document.rhythmVoices;
  const cut = buildRhythmTimeline(document, soprano, 1, 2, { firstBeat: 2, lastBeat: 1 }) as RhythmTimeline;
  const { otherParts, unavailable } = otherPartsPlayback(document, soprano, cut);
  expect(unavailable).toBe(false);
  expect(otherParts).toEqual([
    [{ midi: 64, start: 0, end: .5 }, { midi: 69, start: .5, end: 1 }],
    [{ midi: 62, start: 0, end: .5 }, { midi: 65, start: .5, end: 1 }],
  ]);
  expect(otherParts.map(notes => playbackNotesAtSpeed(notes, .5))).toEqual([
    [{ midi: 64, start: 0, end: 1 }, { midi: 69, start: 1, end: 2 }],
    [{ midi: 62, start: 0, end: 1 }, { midi: 65, start: 1, end: 2 }],
  ]);
});


it('uses the local denominator beat through tempo changes and mixed meters', () => {
  const document = loadMelodyScore(new TextEncoder().encode(xml.replace('tempo="60"', 'tempo="80"')));
  const [soprano] = document.rhythmVoices;
  const timeline = buildRhythmTimeline(document, soprano, 0, 2) as RhythmTimeline;
  expect(timeline.targets[0].beatSeconds).toBe(.5); // A quarter at 120 BPM.
  expect(timeline.targets.at(-1)?.beatSeconds).toBe(.375); // An eighth at 80 quarter-notes/minute.
});

it.each([.75, 1, 2])('scores signed millisecond errors independently of speed %s', speed => {
  const offsets = [0, 20, 30, 40, 50, 51, 80, 100, 110];
  const targets = offsets.map((_, i) => ({ time: (i + 1) / speed, beatSeconds: .5 / speed }));
  const timing = lockRhythmTiming(speed, 10, targets);
  for (const sign of [-1, 1]) {
    const taps = targets.map(({ time }, i) => time + sign * offsets[i] / 1000);
    const result = scoreRhythm(targets, taps, timing);
    expect(result.targets.map(note => Number(note.points.toFixed(2)))).toEqual([100, 100, 83.33, 66.67, 50, 49, 20, 0, 0]);
    expect(result.counts).toMatchObject({ onTime: 5, [sign < 0 ? 'early' : 'late']: 4, missed: 0, extra: 0 });
    expect(result.targets.at(-1)?.errorMs).toBeCloseTo(sign * 110);
    expect(result.points).toBe(52.11);
  }
});

it('awards the highest rhythm badge from note accuracy and exact points', () => {
  const taps = Array.from({ length: 20 }, (_, time) => time);
  const targets = taps.map(time => ({ time, beatSeconds: .5 }));
  const timing = lockRhythmTiming(1, 20, targets);
  const score = (recorded: number[]) => scoreRhythm(targets, recorded, timing);
  const near = score(taps.slice(0, 19).map(time => time + .02));
  expect(near.points).toBe(95);
  expect(rhythmBadgeForScore(near)).toBe('near');
  expect(rhythmBadgeForScore(score(taps.slice(0, 18)))).toBeUndefined();
  expect(rhythmBadgeForScore(score([...taps, .5]))).toBe('near');
  expect(rhythmBadgeForScore(score([...taps, .5, 1.5]))).toBeUndefined();
  const rounded = score([.020001, ...taps.slice(1)]);
  expect(rounded.points).toBe(100);
  expect(rhythmBadgeForScore(rounded)).toBe('all');
  expect(rhythmBadgeForScore(score(taps))).toBe('perfect');
});

it('keeps the inclusive 50 ms line for the opening, dense neighbors and last tap', () => {
  const targets = [0, .0625, .3125].map(time => ({ time, beatSeconds: .25 }));
  const timing = lockRhythmTiming(1, .3125, targets);
  const score = scoreRhythm(targets, [-.25, -.05, .0125, .3625], timing);
  expect(score.counts).toMatchObject({ onTime: 3, missed: 0, extra: 0 });
  expect(score.points).toBe(50);
  const single = scoreRhythm(targets, [.04], timing);
  expect(single.targets[0].status).toBe('missed');
  expect(single.targets[1].errorMs).toBeCloseTo(-22.5);
  expect(single.counts.onTime).toBe(1);
});

it('keeps the scoring window open at a fast eighth-note pulse and 1.5×', () => {
  const document = loadMelodyScore(new TextEncoder().encode(xml.replace('tempo="60"', 'tempo="240"')));
  const [soprano] = document.rhythmVoices;
  const timeline = buildRhythmTimeline(document, soprano, 2, 2) as RhythmTimeline;
  const speed = 1.5;
  const targets = timeline.targets.map(({ time, beatSeconds }) => ({ time: time / speed, beatSeconds: beatSeconds / speed }));
  expect(targets).toHaveLength(1);
  const [{ time, beatSeconds }] = targets;
  expect(beatSeconds).toBeCloseTo(.0833333333);
  const timing = lockRhythmTiming(speed, timeline.duration, targets);
  const scoreAt = (offset: number) => scoreRhythm(targets, [time + offset], timing);
  expect(scoreAt(.04).points).toBe(66.67);
  expect(scoreAt(.08).points).toBe(20);
  expect(scoreAt(.11).counts).toMatchObject({ late: 1, missed: 0, extra: 0 });
});

it('keeps the full-score line when a slow meter has very close attacks', () => {
  const denseXml = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Soprano</part-name></score-part></part-list>
<part id="P1"><measure number="1"><attributes><divisions>32</divisions><time><beats>2</beats><beat-type>2</beat-type></time></attributes>
<direction><sound tempo="120"/></direction>${note('C', 1, '128th')}${note('D', 1, '128th')}</measure></part></score-partwise>`;
  const document = loadMelodyScore(new TextEncoder().encode(denseXml));
  const timeline = buildRhythmTimeline(document, document.rhythmVoices[0], 0, 0) as RhythmTimeline;
  expect(timeline.targets.map(({ time, beatSeconds }) => [time, beatSeconds])).toEqual([[0, 1], [.015625, 1]]);
  const timing = lockRhythmTiming(1, timeline.duration, timeline.targets);
  const withinFullScore = scoreRhythm(timeline.targets, [0, .015625 - .008], timing);
  expect(withinFullScore.targets[1]).toMatchObject({ status: 'onTime', points: 100 });
  expect(scoreRhythm(timeline.targets, [0, .015625 - .011], timing).targets[1].points).toBe(100);
});

it('reuses fast taps with fixed, manual and automatic offsets', () => {
  const targets = Array.from({ length: 8 }, (_, i) => ({ time: i * .25, beatSeconds: .25 }));
  const timing = lockRhythmTiming(1, 2, targets);
  const taps = targets.map(({ time }) => time + .035);
  const original = scoreRhythm(targets, taps, timing);
  expect(original).toMatchObject({ counts: { onTime: 8 }, points: 75 });
  expect(scoreRhythm(targets, taps, timing, 10).points).toBe(91.67);
  const aligned = alignRhythmTake(targets, taps, timing, 0, original);
  expect(aligned).toMatchObject({ kind: 'aligned', shift: 35, delay: 35, score: { points: 100 } });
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
  expect(early.targets[0].points).toBeCloseTo(25);
  expect(early.points).toBe(62.5);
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
  const tap = rhythmReplaySamples(rate);
  expect(tap.length / rate).toBe(.012);
  const rms = (samples: Float32Array) => Math.sqrt(samples.reduce((sum, value) => sum + value ** 2, 0) / samples.length);
  const crossings = (samples: Float32Array) => samples.reduce((count, value, i) => count + Number(i > 0 && samples[i - 1] <= 0 && value > 0), 0);
  expect(rms(tap)).toBeCloseTo(.115, 5);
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

it('finds zero across a distant preset, keeping a missed edge and an outlier in the score', () => {
  const targets = [0, .5, 1.25, 1.75, 2, 2.5, 3.25, 4].map(time => ({ time, beatSeconds: .5 }));
  const timing = lockRhythmTiming(1, 4.5, targets), preset = 280;
  const raw = targets.slice(1).map(({ time }, index) => time + (index === 3 ? .1 : 0));
  const original = scoreRhythm(targets, raw, timing, preset);
  expect(alignRhythmTake(targets, raw, timing, preset, original)).toMatchObject({
    kind: 'aligned', delay: 0, shift: -preset, score: { counts: { onTime: 6, missed: 1, late: 1 } },
  });
});

it('calibrates signed errors with one missed attack, one extra tap, and two timing outliers', () => {
  const targets = [0, .5, 1.25, 1.75, 2.5, 3, 3.75, 4.25, 5].map(time => ({ time, beatSeconds: .5 }));
  const timing = lockRhythmTiming(1, 5.5, targets);
  const delay = 75;
  const taps = targets.flatMap(({ time }, index) => index === 4 ? []
    : [time + (delay + (index === 2 ? -95 : index === 6 ? 100 : 0)) / 1000]);
  taps.push(2.875);
  const original = scoreRhythm(targets, taps, timing);
  const aligned = alignRhythmTake(targets, taps, timing, 0, original);
  const scored = scoreRhythm(targets, taps, timing, delay);
  expect(aligned).toEqual({ kind: 'aligned', delay, shift: delay, score: scored });
  expect(scored.counts).toEqual({ onTime: 6, early: 1, late: 1, missed: 1, extra: 1 });
  expect(scored.targets[4].status).toBe('missed');
  expect(scored.taps.find(tap => tap.status === 'extra')?.time).toBeCloseTo(2.8);
  expect(scored.points).toBeLessThan(80);
});

it.each([
  { delay: 80, tapsMs: [40, 620, 1040, 1620, 2040, 2620, 3040, 3620], points: 66.67, extra: 0, missed: 0 },
  { delay: 80, tapsMs: [40, 620, 1080, 1540, 2120, 2580, 3080, 3580], points: 83.33, extra: 0, missed: 0 },
  { delay: 80, tapsMs: [60, 600, 1080, 1560, 2100, 2580, 3080, 3560], points: 100, extra: 0, missed: 0 },
  { delay: 80, tapsMs: [63, 597, 1080, 1330, 1580, 2097, 2580, 3080, 3580], points: 88.89, extra: 1, missed: 0 },
  { delay: -80, tapsMs: [-97, 437, 920, 1903, 2437, 2920, 3420], points: 87.5, extra: 0, missed: 1 },
])('fits $delay ms with jitter, $extra extra and $missed missed', ({ delay, tapsMs, points, extra, missed }) => {
  const targets = Array.from({ length: 8 }, (_, i) => ({ time: i * .5, beatSeconds: .5 }));
  const timing = lockRhythmTiming(1, 4, targets);
  const taps = tapsMs.map(ms => ms / 1000);
  const original = scoreRhythm(targets, taps, timing);
  const aligned = alignRhythmTake(targets, taps, timing, 0, original);
  expect(aligned).toMatchObject({ kind: 'aligned', delay, score: { points, counts: { onTime: 8 - missed, extra, missed } } });
});

it('rejects short, sparse, drifting and ambiguous alignment, and reports range without clipping', () => {
  const evaluate = (times: number[], offsets: number[], baseline = 80) => {
    const targets = times.map(time => ({ time, beatSeconds: .5 }));
    const timing = lockRhythmTiming(1, times.at(-1)! + .5, targets);
    const raw = offsets.map((offset, i) => times[i] + (baseline + offset) / 1000);
    return alignRhythmTake(targets, raw, timing, baseline, scoreRhythm(targets, raw, timing, baseline));
  };
  const grid = Array.from({ length: 8 }, (_, i) => i * .5);
  expect(evaluate(grid.slice(0, 5), Array(5).fill(60))).toEqual({ kind: 'insufficientRhythmEvents' });
  expect(evaluate(grid, Array(4).fill(60))).toEqual({ kind: 'insufficientRhythmEvents' });
  expect(evaluate(grid, [40, 46, 52, 58, 64, 70, 76, 82])).toEqual({ kind: 'unclear' });
  expect(evaluate(grid.map(time => time / 2), [40, 46, 52, 58, 64, 70, 76, 82])).toEqual({ kind: 'unclear' });
  expect(evaluate(grid.map(time => time / 4), Array(7).fill(60))).toEqual({ kind: 'unclear' });
  expect(evaluate(grid, Array(8).fill(60), 250)).toEqual({ kind: 'outOfRange' });
  expect(evaluate(grid, Array(8).fill(-60), -250)).toEqual({ kind: 'outOfRange' });
  expect(evaluate(grid, Array(8).fill(0))).toMatchObject({
    kind: 'aligned', delay: 80, shift: 0, score: { points: 100, counts: { missed: 0, extra: 0 } },
  });
});

it('schedules all taps at the cap and skips only expired taps at a late refill above the cap', () => {
  vi.useFakeTimers();
  try {
    let clock = 40;
    const scheduled: number[] = [];
    const context = {
      get currentTime() { return clock; },
      destination: {},
      createBufferSource: () => ({ connect() {}, start(time: number) { scheduled.push(time); } }),
    } as unknown as AudioContext;
    const buffer = {} as AudioBuffer;
    const start = 40.125;
    const taps = Array.from({ length: 257 }, (_, index) => ({ time: index * .125, accent: 0 as const }));
    const times = taps.map(({ time }) => start + time);

    scheduleRhythmReplayTaps(context, buffer, start, taps.slice(0, 256));
    expect(scheduled.splice(0)).toEqual(times.slice(0, 256));
    expect(vi.getTimerCount()).toBe(0);

    const stop = scheduleRhythmReplayTaps(context, buffer, start, taps);
    expect(scheduled.splice(0)).toEqual(times.slice(0, 5));
    clock = 41.5;
    vi.advanceTimersByTime(200);
    expect(scheduled.splice(0)).toEqual(times.slice(11, 17));
    stop?.();
    expect(vi.getTimerCount()).toBe(0);
    clock = 42.5;
    vi.advanceTimersByTime(200);
    expect(scheduled).toEqual([]);
  } finally { vi.useRealTimers(); }
});

it('projects the chosen part and keeps piano pitches and rests when replayed alongside taps', () => {
  const flute = xml.replace('<part-name>Alto</part-name>', '<part-name>Alto</part-name>' +
    '<score-instrument id="A-I1"><instrument-name>Flute</instrument-name></score-instrument>' +
    '<midi-instrument id="A-I1"><midi-channel>2</midi-channel><midi-program>74</midi-program></midi-instrument>');
  const document = loadMelodyScore(new TextEncoder().encode(flute));
  const [soprano, alto] = document.rhythmVoices;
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

  const tap = rhythmReplaySamples(rate);
  for (const offset of [-.03, 0, .03]) {
    const start = Math.round((part[0][0].start + offset) * rate);
    const mixPeak = stereo.reduce((peak, sample, index) => {
      const tapIndex = Math.floor(index / 2) - start;
      return Math.max(peak, Math.abs(sample + (tap[tapIndex] ?? 0)));
    }, 0);
    expect(mixPeak).toBeLessThan(1);
  }
});
