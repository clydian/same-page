import workletUrl from '../sight-singing/capture-processor.js?url&no-inline';
import { livePitchChunkSize, type PitchMode } from '../sight-singing/live-pitch';
import type { PitchFrame } from '../sight-singing/pitch-feedback';
import { firstFrameAt } from '../sight-singing/pitch-trace';

export type PitchInputChunk = {
  pitch: Record<PitchMode, { frames: PitchFrame[]; current: PitchFrame; finalTime: number }>;
  samples: Float32Array<ArrayBuffer>;
  rate: number;
  startTime: number;
};

export type PitchAnalysis = Omit<PitchInputChunk, 'rate'> & { historyStart: number };
const monitorPitchModes = ['clear', 'all'] as const;

export async function openPitchInput(signal: AbortSignal, onChunk: (chunk: PitchInputChunk) => void, onEnded: () => void, onNeedsGesture: (resume: () => void) => void) {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined' || typeof AudioWorkletNode === 'undefined') {
    throw new DOMException('Microphone is unavailable', 'NotSupportedError');
  }
  const context = new AudioContext();
  let stream: MediaStream | undefined, node: AudioWorkletNode | undefined, analysis: Worker | undefined;
  const close = () => {
    signal.removeEventListener('abort', close);
    node?.port.close();
    node?.disconnect();
    analysis?.terminate();
    stream?.getTracks().forEach(track => track.stop());
    if (context.state !== 'closed') void context.close().catch(() => {});
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    const { sampleRate } = context;
    const reader = analysis = new Worker(new URL('./pitch-input.worker.ts', import.meta.url), { type: 'module' });
    const history: Record<PitchMode, PitchFrame[]> = { all: [], clear: [] };
    reader.onmessage = ({ data }: MessageEvent<PitchAnalysis>) => {
      if (signal.aborted) return;
      const { historyStart, pitch, samples, startTime } = data;
      for (const mode of monitorPitchModes) {
        const track = pitch[mode], frames = history[mode];
        const expired = firstFrameAt(frames, historyStart);
        if (expired) frames.splice(0, expired);
        // Retain the same array for live drawing and any take that references it.
        if (track.frames.length) {
          const first = firstFrameAt(frames, track.frames[0].time);
          frames.splice(first, frames.length - first, ...track.frames);
        }
        track.frames = frames;
      }
      onChunk({ pitch, samples, rate: sampleRate, startTime });
    };
    reader.onerror = reader.onmessageerror = () => { if (!signal.aborted) onEnded(); };
    reader.postMessage(sampleRate);
    const microphone = navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    }).then(opened => {
      if (signal.aborted || context.state === 'closed') opened.getTracks().forEach(track => track.stop());
      else stream = opened;
      return opened;
    });
    const ready = Promise.all([microphone, context.audioWorklet.addModule(workletUrl)]).then(([opened]) => {
      signal.throwIfAborted();
      if (context.state !== 'running') onNeedsGesture(() => { void context.resume().catch(() => {}); });
      return opened;
    });
    const [opened] = await Promise.all([ready, context.resume()]);
    signal.throwIfAborted();
    node = new AudioWorkletNode(context, 'sight-singing-capture', {
      channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1],
      processorOptions: { beatFrames: 0, beats: 0, durationFrames: Infinity, chunkFrames: livePitchChunkSize },
    });
    node.port.onmessage = ({ data }: MessageEvent<{ samples: Float32Array<ArrayBuffer> }>) => {
      if (signal.aborted) return;
      const { samples } = data;
      reader.postMessage(samples, [samples.buffer]);
    };
    node.onprocessorerror = onEnded;
    opened.getAudioTracks().forEach(track => track.addEventListener('ended', onEnded, { once: true }));
    // The worklet outputs silence; microphone audio is never monitored back.
    context.createMediaStreamSource(opened).connect(node).connect(context.destination);
    return opened;
  } catch (error) {
    close();
    throw error;
  }
}
