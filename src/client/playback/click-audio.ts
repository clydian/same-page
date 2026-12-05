export function schedulePracticeClick(context: AudioContext, buffer: AudioBuffer, time: number, output: AudioNode = context.destination) {
  const pulse = context.createBufferSource();
  pulse.buffer = buffer;
  pulse.connect(output);
  pulse.start(time);
}

/** A dry transient has finished before two taps 15 ms apart begin to overlap. */
export function clickSamples(rate: number, pitch = 1, level = .115) {
  const duration = .012;
  const output = new Float32Array(Math.round(rate * duration));
  const [fundamental, overtone, mix] = [2250, 4250, .23];
  let squared = 0;
  for (let index = 0; index < output.length; index++) {
    const time = index / rate, phase = 2 * Math.PI * time * pitch;
    const envelope = Math.min(1, time / .00055) * (1 - time / duration) ** 2;
    const sample = (Math.sin(phase * fundamental) + mix * Math.sin(phase * overtone)) * envelope;
    output[index] = sample;
    squared += sample * sample;
  }
  const gain = level / Math.sqrt(squared / output.length);
  return output.map(sample => sample * gain);
}
