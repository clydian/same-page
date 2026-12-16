export const minBpm = 30;
export const maxBpm = 300;

export const denominators = [2, 4, 8, 16] as const;
export type Denominator = typeof denominators[number];
export type Meter = { numerator: number; denominator: Denominator; grouping?: readonly number[] };
export type Subdivision = 'off' | 'binary' | 'triplet' | 'written';
export type TempoUnit = 'half' | 'quarter' | 'eighth' | 'sixteenth' | 'dottedQuarter' | 'dottedEighth';

export const meterName = ({ numerator, denominator }: Meter) => `${numerator}/${denominator}`;

export const commonMeters: readonly Meter[] = [
  { numerator: 2, denominator: 4 }, { numerator: 3, denominator: 4 },
  { numerator: 4, denominator: 4 }, { numerator: 6, denominator: 8 },
];

const singleUnits: Record<Denominator, TempoUnit> = { 2: 'half', 4: 'quarter', 8: 'eighth', 16: 'sixteenth' };

export function groupingOptions({ numerator, denominator }: Meter): ReadonlyArray<readonly number[]> {
  if (denominator < 8) return [];
  if (numerator === 5) return [[2, 3], [3, 2]];
  if (numerator === 7) return [[2, 2, 3], [2, 3, 2], [3, 2, 2]];
  return [];
}

export function meterDetails(meter: Meter) {
  const { numerator, denominator, grouping } = meter;
  const compound = denominator >= 8 && numerator >= 6 && numerator % 3 === 0;
  const unequal = grouping ?? groupingOptions(meter)[0];
  const groups = unequal ?? Array<number>(compound ? numerator / 3 : numerator).fill(compound ? 3 : 1);
  const unit: TempoUnit = compound ? (denominator === 8 ? 'dottedQuarter' : 'dottedEighth') : singleUnits[denominator];
  const subdivisions: readonly Subdivision[] = unequal ? ['off', 'written'] : compound ? ['off', 'written'] : ['off', 'binary', 'triplet'];
  return { groups, unit, subdivisions, unequal: Boolean(unequal) };
}

export type Pulse = { beat: number; part: number; length: number; accent: 0 | 1 | 2 };

export function metronomePattern(meter: Meter, subdivision: Subdivision) {
  const details = meterDetails(meter);
  const selected = details.subdivisions.includes(subdivision) ? subdivision : 'off';
  const counts = details.groups.map(group => selected === 'written' ? group : selected === 'triplet' ? 3 : selected === 'binary' ? 2 : 1);
  const pulses = counts.flatMap((count, beat) => Array.from({ length: count }, (_, part): Pulse => ({
    beat, part,
    // A compound group is one dotted beat. An unequal group lasts as many
    // denominator notes as it contains, so those notes keep a steady tempo.
    length: (details.unequal ? details.groups[beat] : 1) / count,
    accent: part > 0 ? 0 : beat === 0 ? 2 : 1,
  })));
  return { ...details, counts, pulses };
}
