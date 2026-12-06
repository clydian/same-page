import { createLivePitch, type PitchMode } from '../sight-singing/live-pitch';
import { firstFrameAt } from '../sight-singing/pitch-trace';
import type { PitchAnalysis } from './pitch-input';

// The standalone monitor covers up through D♯8 without changing sight-singing scoring.
const monitorMaxHz = 5000;

self.onmessage = ({ data: rate }: MessageEvent<number>) => {
  const pitch = createLivePitch(rate, monitorMaxHz, 0, 8);
  const sentThrough: Record<PitchMode, number> = { all: -Infinity, clear: -Infinity };
  let received = 0;

  function read(mode: PitchMode) {
    const history = pitch.frames(mode);
    // Later analysis can still revise the tail beyond the previously finalized time.
    const frames = history.slice(firstFrameAt(history, sentThrough[mode] + 1e-7));
    const finalTime = sentThrough[mode] = pitch.finalTime(mode);
    return { frames, finalTime, current: pitch.current(mode) };
  }

  self.onmessage = ({ data: samples }: MessageEvent<Float32Array<ArrayBuffer>>) => {
    pitch.append(samples);
    const result: PitchAnalysis = {
      samples,
      startTime: received / rate,
      historyStart: pitch.frames('all')[0]?.time ?? 0,
      pitch: { all: read('all'), clear: read('clear') },
    };
    received += samples.length;
    self.postMessage(result, { transfer: [samples.buffer] });
  };
};
