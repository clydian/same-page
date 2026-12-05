import { expect, test } from 'vitest';
import { metronomePattern } from './pattern';
import { emptyTapTempo, recordTap, type TapTempo } from './tap-tempo';

test('simple and compound subdivisions keep the main pulse duration', () => {
  const simple = metronomePattern({ numerator: 3, denominator: 4 }, 'binary');
  expect(simple.unit).toBe('quarter');
  expect(simple.pulses.map(pulse => pulse.length)).toEqual(Array(6).fill(.5));

  for (const numerator of [6, 9, 12]) {
    const meter = { numerator, denominator: 8 } as const;
    const compound = metronomePattern(meter, 'written');
    expect(compound.unit).toBe('dottedQuarter');
    expect(compound.pulses).toHaveLength(numerator);
    expect(compound.pulses.map(pulse => pulse.length)).toEqual(Array(numerator).fill(1 / 3));
    expect(compound.pulses.slice(0, 6).map(pulse => pulse.accent)).toEqual([2, 0, 0, 1, 0, 0]);
    expect(metronomePattern(meter, 'off').pulses).toHaveLength(numerator / 3);
    expect(metronomePattern(meter, 'binary').pulses).toEqual(metronomePattern(meter, 'off').pulses);
  }
});

test('unequal groups use the written note for BPM in either subdivision mode', () => {
  for (const [numerator, grouping] of [[5, [3, 2]], [7, [2, 3, 2]]] as const) {
    const meter = { numerator, denominator: 8, grouping } as const;
    const groups = metronomePattern(meter, 'off');
    expect(groups.unit).toBe('eighth');
    expect(groups.pulses.map(pulse => pulse.length)).toEqual(grouping);
    const subdivided = metronomePattern(meter, 'written');
    expect(subdivided.counts).toEqual(grouping);
    expect(subdivided.pulses.map(pulse => pulse.length)).toEqual(Array(numerator).fill(1));
    expect(subdivided.pulses.filter(pulse => pulse.accent > 0).map(pulse => pulse.part)).toEqual(grouping.map(() => 0));
  }
});

function addIntervals(intervals: readonly number[], state = recordTap(emptyTapTempo, 0)): TapTempo {
  return intervals.reduce((tap, interval) => recordTap(tap, (tap.lastTap ?? 0) + interval), state);
}

test('tap tempo waits for support and keeps isolated half- and double-time intervals as observations', () => {
  expect(addIntervals([500]).estimate).toBeNull();
  expect(addIntervals([500, 1000]).estimate).toBeNull();
  const steady = addIntervals([500, 505, 495, 500]);
  expect(steady.estimate).toBeCloseTo(500, -1);
  const missed = addIntervals([1000], steady);
  expect(missed.estimate).toBeCloseTo(500, -1);
  const extra = addIntervals([250, 250], missed);
  expect(extra.estimate).toBeCloseTo(500, -1);
  expect(extra.intervals.slice(-3)).toEqual([1000, 250, 250]);
  expect(addIntervals([500], extra).estimate).toBeCloseTo(500, -1);

  // An extra tap can split one beat in two, even just after a session starts.
  expect(addIntervals([500, 500, 250, 250]).estimate).toBeCloseTo(500, -1);
});

test('decaying the tempo distribution lets a sustained change replace the old peak', () => {
  const steady = addIntervals(Array<number>(24).fill(500));
  const transition = addIntervals([600, 600, 600], steady);
  expect(transition.estimate).toBeCloseTo(500, -1);
  expect(addIntervals([600], transition).estimate).toBeCloseTo(600, -1);
  expect(addIntervals([250, 250, 250, 250], steady).estimate).toBeCloseTo(250, -1);
  expect(addIntervals([1000, 1000, 1000, 1000], steady).estimate).toBeCloseTo(1000, -1);
  expect(transition.intervals).toHaveLength(8);
});

test('slow taps get a full interval window and a longer pause starts fresh', () => {
  const slow = addIntervals([1985, 2020, 1990]);
  expect(slow.count).toBe(4);
  expect(slow.estimate).toBeCloseTo(2000, -1);
  expect(addIntervals([4000], slow).estimate).toBeCloseTo(2000, -1);
  const reset = addIntervals([4600], slow);
  expect(reset).toMatchObject({ count: 1, intervals: [], estimate: null });
  expect(addIntervals([2000, 2000], reset).estimate).toBeCloseTo(2000, 5);
});
