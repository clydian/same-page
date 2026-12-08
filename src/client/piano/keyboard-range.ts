export const octaveWidth = 7;
const pitchClasses = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
let whiteIndex = -1;
export const pianoKeys = Array.from({ length: 88 }, (_, index) => {
  const midi = 21 + index;
  const pitch = pitchClasses[midi % 12];
  const black = pitch.endsWith('♯');
  if (!black) whiteIndex++;
  return { midi, name: `${pitch}${Math.floor(midi / 12) - 1}`, black, whiteIndex };
});
export const whiteKeys = pianoKeys.filter(key => !key.black);
export const middleC = whiteKeys.findIndex(key => key.midi === 60);

export function keyboardRange(start: number, width: number) {
  const first = whiteKeys[start];
  // A split between rows is at a white key's left edge. Keep the preceding
  // sharp on the lower row, so a split never leaves a semitone unplayable.
  const last = pianoKeys[(whiteKeys[start + width]?.midi ?? 109) - 22];
  return {
    first: first.name,
    last: last.name,
    keys: pianoKeys.slice(first.midi - 21, last.midi - 20).map(key => ({
      ...key, position: Math.min(width - .3, key.whiteIndex - start + Number(key.black)) / width * 100,
    })),
  };
}
