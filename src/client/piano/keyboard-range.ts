export const octaveWidth = 7;
const pitchClasses = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const firstMidi = 21;
const lastMidi = 108;
let whiteIndex = -1;
const pianoKeys = Array.from({ length: lastMidi - firstMidi + 1 }, (_, index) => {
  const midi = firstMidi + index;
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
  const endMidi = whiteKeys[start + width]?.midi ?? lastMidi + 1;
  return {
    first: first.name,
    last: pianoKeys[endMidi - firstMidi - 1].name,
    keys: pianoKeys.slice(first.midi - firstMidi, endMidi - firstMidi).map(key => ({
      ...key, position: (key.whiteIndex - start + Number(key.black)) / width * 100,
    })),
  };
}
