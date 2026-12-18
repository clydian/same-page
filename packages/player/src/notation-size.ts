export const defaultNotationScale = .8;
export const lyricSizeRange = { min: 12, standard: 18, max: 24, step: .5 };

// alphaTab scales lyrics along with the staff. Keep stored sizes visually
// equivalent at the new default, then let reflow scale the whole score.
export function lyricFontSize(size: number) {
  return size * .75;
}
