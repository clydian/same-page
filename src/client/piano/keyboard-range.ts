export const octaveWidth = 7;
const pitchClasses = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
let whiteIndex = -1;
export const pianoKeys = Array.from({ length: 88 }, (_, index) => {
  const midi = 21 + index;
  const pitch = pitchClasses[midi % 12];
  const black = pitch.endsWith('♯');
  if (!black) whiteIndex++;
  const octave = Math.floor(midi / 12) - 1;
  return { midi, name: `${pitch}${octave}`, black, whiteIndex, octave };
});
export const whiteKeys = pianoKeys.filter(key => !key.black);
export const middleC = whiteKeys.findIndex(key => key.midi === 60);

export function keyboardRange(start: number, width: number) {
  const first = whiteKeys[start];
  // Keep the trailing sharp at the edge so adjacent ranges cover every semitone.
  const last = pianoKeys[(whiteKeys[start + width]?.midi ?? 109) - 22];
  return {
    first: first.name,
    last: last.name,
    keys: pianoKeys.slice(first.midi - 21, last.midi - 20).map(key => ({
      ...key, position: (key.whiteIndex - start + Number(key.black)) / width * 100,
    })),
  };
}
