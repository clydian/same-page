export type BeatAccent = 0 | 1 | 2;
export type PracticeClick = { time: number; accent: BeatAccent };

export function practiceBeatAccent(beat: number, numerator: number, denominator: number): BeatAccent {
  if (beat === 0) return 2;
  return denominator === 8 && numerator >= 6 && numerator % 3 === 0 && beat % 3 === 0 ? 1 : 0;
}
