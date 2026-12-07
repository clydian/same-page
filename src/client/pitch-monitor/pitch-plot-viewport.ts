export function createPitchPlotViewport(right: number, seconds: number, center: number, semitones: number) {
  const left = right - seconds;
  const top = center + semitones / 2;
  const bottom = top - semitones;
  return {
    left, right, seconds, top, bottom, semitones,
    x: (time: number) => (time - left) / seconds,
    y: (midi: number) => (top - midi) / semitones,
  };
}

export type PitchPlotViewport = ReturnType<typeof createPitchPlotViewport>;
