import workletUrl from './capture-processor.js?url&no-inline';
import { pcm16, waveFile } from '../playback/pcm-audio';
import { loadPracticeClicks, practiceBeatAccent, schedulePracticeClick } from '../playback/practice-metronome';
import { loadPracticeSoundFont } from '../playback/practice-soundfont';
import { createChoirBacking, scheduleChoirBacking } from './choir-backing';
import { targetPitches, type Melody, type PlaybackNote } from './melody';
import { createLivePitch, livePitchChunkSize } from './live-pitch';
import { frequency, type PitchFrame } from './pitch-feedback';
import { calibrationDuration, calibrationTimes, calibrationTone, estimateRecordingLatency,
  recordingOffsetFrames } from './recording-latency';
import type { ChallengeMix } from './use-challenge-mix';

type MicrophoneError = 'microphoneUnavailable' | 'microphoneDenied' | 'microphoneBlocked' | 'microphoneUnreadable' | 'microphoneUnsupported';
export type CaptureError = MicrophoneError | 'audioInterrupted' | 'audioFailure';
type CaptureCallbacks = {
  onCount(count: number): void;
  onFrame(frame: PitchFrame, pitchFrames: PitchFrame[]): void;
  onComplete(pitchFrames: PitchFrame[], recording: Blob): void;
  onError(error: CaptureError): void;
};

type CaptureMix = Pick<ChallengeMix, 'backing' | 'metronome'>;

const microphoneConstraints: MediaStreamConstraints = {
  audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  video: false,
};

async function microphoneError(reason: unknown): Promise<CaptureError> {
  switch (reason instanceof DOMException ? reason.name : '') {
    case 'NotFoundError': return 'microphoneUnavailable';
    case 'NotSupportedError': return 'microphoneUnsupported';
    case 'AbortError':
    case 'NotReadableError': return 'microphoneUnreadable';
    case 'SecurityError': return 'microphoneBlocked';
    case 'NotAllowedError': {
      // Browsers can use this error for a dismissed prompt, site permissions,
      // browser policy or OS privacy settings. Query only after the request.
      try {
        const status = await navigator.permissions?.query({ name: 'microphone' as PermissionName });
        if (status && status.state !== 'prompt') return 'microphoneBlocked';
      } catch { /* Some browsers don't expose a microphone permission status. */ }
      return 'microphoneDenied';
    }
    default: return 'audioFailure';
  }
}

export async function measureRecordingLatency(signal: AbortSignal) {
  const context = new AudioContext();
  let stream: MediaStream | undefined, worklet: AudioWorkletNode | undefined;
  const cleanup = () => {
    stream?.getTracks().forEach(track => track.stop());
    worklet?.port.close();
    worklet?.disconnect();
    if (context.state !== 'closed') void context.close().catch(() => {});
  };
  signal.addEventListener('abort', cleanup, { once: true });
  try {
    signal.throwIfAborted();
    const microphone = navigator.mediaDevices.getUserMedia(microphoneConstraints).then(opened => {
      if (signal.aborted || context.state === 'closed') opened.getTracks().forEach(track => track.stop());
      else stream = opened;
      return opened;
    });
    const [opened] = await new Promise<[MediaStream, void, void]>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      void Promise.all([microphone, context.resume(), context.audioWorklet.addModule(workletUrl)])
        .then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
    signal.throwIfAborted();
    const { sampleRate } = context;
    const tone = calibrationTone(sampleRate);
    const durationFrames = Math.ceil(calibrationDuration * sampleRate);
    const startFrame = Math.ceil((context.currentTime + .15) * sampleRate / 128) * 128;
    worklet = new AudioWorkletNode(context, 'sight-singing-capture', {
      channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1],
      processorOptions: { beats: 0, beatFrames: 0, durationFrames, chunkFrames: 4096, startFrame },
    });
    const recorder = worklet;
    const input = context.createMediaStreamSource(opened);
    input.connect(recorder).connect(context.destination);
    const buffer = context.createBuffer(1, tone.length, sampleRate);
    buffer.getChannelData(0).set(tone);
    for (const time of calibrationTimes) {
      const pulse = context.createBufferSource();
      pulse.buffer = buffer;
      pulse.connect(context.destination);
      pulse.start((startFrame + Math.round(time * sampleRate)) / sampleRate);
    }
    const samples = new Float32Array(durationFrames);
    let received = 0;
    return await new Promise<number | null>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      recorder.onprocessorerror = () => { signal.removeEventListener('abort', abort); reject(new Error('capture_failed')); };
      recorder.port.onmessage = ({ data }: MessageEvent<{ samples: Float32Array; done: boolean }>) => {
        samples.set(data.samples, received);
        received += data.samples.length;
        if (data.done) {
          signal.removeEventListener('abort', abort);
          resolve(estimateRecordingLatency(samples, tone, sampleRate));
        }
      };
    });
  } finally {
    signal.removeEventListener('abort', cleanup);
    cleanup();
  }
}

function outputGain(context: BaseAudioContext, level: number) {
  const gain = context.createGain();
  gain.gain.value = level;
  gain.connect(context.destination);
  return gain;
}

function setOutputLevel(gain: GainNode | undefined, level: number) {
  gain?.gain.setTargetAtTime(level, gain.context.currentTime, .01);
}

export function beginCapture(melody: Melody, callbacks: CaptureCallbacks, backing: PlaybackNote[][],
  mix: CaptureMix, latency: number, previewContext?: AudioContext) {
  let active = true, finishing = false;
  let captureStart = 0;
  let context = previewContext, stream: MediaStream | undefined;
  let input: MediaStreamAudioSourceNode | undefined, worklet: AudioWorkletNode | undefined;
  let cancelBacking: (() => void) | undefined;
  let backingGain: GainNode | undefined, clickGain: GainNode | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const dispose = () => {
    if (!active) return;
    active = false;
    clearTimeout(deadline);
    cancelBacking?.();
    stream?.getTracks().forEach(track => track.stop());
    worklet?.port.close();
    worklet?.disconnect();
    input?.disconnect();
    if (context && context.state !== 'closed') void context.close().catch(() => {});
  };
  const fail = (reason: CaptureError) => {
    if (!active) return;
    dispose();
    callbacks.onError(reason);
  };
  void (async () => {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined' ||
      typeof AudioWorkletNode === 'undefined') {
      queueMicrotask(() => fail('microphoneUnsupported'));
      return;
    }
    const page = document as Document & { permissionsPolicy?: { allowsFeature(feature: string): boolean }; featurePolicy?: { allowsFeature(feature: string): boolean } };
    if ((page.permissionsPolicy ?? page.featurePolicy)?.allowsFeature('microphone') === false) {
      queueMicrotask(() => fail('microphoneBlocked'));
      return;
    }
    context ??= new AudioContext();
    // Unlock output and ask for the microphone in the same Start gesture.
    // Late permission grants still need to release their tracks after cancellation.
    void context.resume().catch(() => {});
    let opened: MediaStream;
    try {
      opened = await navigator.mediaDevices.getUserMedia(microphoneConstraints);
    } catch (reason) {
      if (active) fail(await microphoneError(reason));
      return;
    }
    if (!active) { opened.getTracks().forEach(track => track.stop()); return; }
    stream = opened;
    deadline = setTimeout(() => fail('audioFailure'), 5000);
    // Opening the microphone can restart the output route after the initial
    // gesture has unlocked Web Audio. Wait for output again before counting in.
    const [,, clickBuffers, soundFont] = await Promise.all([context.resume(), context.audioWorklet.addModule(workletUrl),
      loadPracticeClicks(context), backing.length ? loadPracticeSoundFont() : null]);
    if (!active) return;
    clearTimeout(deadline);
    const { sampleRate } = context;
    const choirBacking = soundFont ? createChoirBacking(backing, melody.duration, soundFont, sampleRate) : null;
    const beatFrames = Math.round(melody.beatSeconds * sampleRate);
    const durationFrames = Math.round(melody.duration * sampleRate);
    const margin = recordingOffsetFrames(sampleRate, 0);
    context.addEventListener('statechange', () => {
      if (context?.state !== 'running') fail('audioInterrupted');
    });
    for (const track of opened.getAudioTracks()) track.addEventListener('ended', () => fail('audioInterrupted'), { once: true });
    input = context.createMediaStreamSource(opened);
    // Keep the count-in, clicks, accompaniment and recording on the audio clock.
    const startFrame = Math.ceil((context.currentTime + .15) * sampleRate / 128) * 128;
    // Fast count-ins can be shorter than the pre-roll needed for negative offsets.
    const countOffset = Math.max(0, margin - beatFrames * melody.beats);
    const countStart = (startFrame + countOffset) / sampleRate;
    const countBeat = beatFrames / sampleRate;
    const start = countStart + melody.beats * countBeat;
    captureStart = start;
    worklet = new AudioWorkletNode(context, 'sight-singing-capture', {
      channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1],
      processorOptions: { beatFrames, beats: melody.beats,
        durationFrames: durationFrames + margin, recordFrom: -margin, countOffset, chunkFrames: livePitchChunkSize, startFrame },
    });
    worklet.onprocessorerror = () => fail('audioFailure');
    const offset = latency / 1000;
    const pitch = createLivePitch(sampleRate, undefined, margin + offset * sampleRate);
    const frames = pitch.frames('clear');
    const chunks: ArrayBuffer[] = [];
    let received = 0;
    worklet.port.onmessage = ({ data }: MessageEvent<{ count: number } | { samples: Float32Array; done: boolean }>) => {
      if (!active) return;
      if ('count' in data) { callbacks.onCount(data.count); return; }
      const { samples, done } = data;
      pitch.append(samples);
      const current = pitch.current('clear');
      // The singer's samples are calibrated, while the accompaniment/playhead
      // stay on the worklet's unshifted clock.
      const time = current.time + offset;
      if (!finishing && time >= 0 && time - samples.length / sampleRate < melody.duration) {
        callbacks.onFrame({ ...current, time: Math.min(time, melody.duration) }, frames);
      }
      chunks.push(pcm16(samples));
      received += samples.length;
      if (done) {
        dispose();
        if (finishing && frames.length > 1) {
          // Missing samples are otherwise unassessable in fixed-delay mode.
          // Keep the same silent pitch grid for every alignment, without padding the WAV.
          const step = frames[1].time - frames[0].time;
          const until = (durationFrames + margin) / sampleRate - offset;
          for (let time = frames[frames.length - 1].time + step; time < until; time += step) {
            frames.push({ time, midi: null });
          }
        }
        callbacks.onComplete(frames, waveFile(chunks, received, sampleRate));
      }
    };
    input.connect(worklet);
    // No microphone samples are copied to the node output.
    worklet.connect(context.destination);
    // Queue the full metronome on the recording clock. Score redraws can delay
    // main-thread timers across several beats while the audio clock keeps running.
    clickGain = outputGain(context, Number(mix.metronome));
    for (let beat = 0; beat < melody.beats; beat++) {
      const accent = practiceBeatAccent(beat, melody.beats, melody.denominator);
      schedulePracticeClick(context, clickBuffers[accent], countStart + beat * countBeat);
    }
    for (const click of melody.clicks) {
      const output = click.time < melody.leadIn ? context.destination : clickGain;
      schedulePracticeClick(context, clickBuffers[click.accent], start + click.time, output);
    }
    deadline = setTimeout(() => fail('audioInterrupted'), 5000 + (beatFrames * melody.beats + durationFrames + margin) / sampleRate * 1000);
    if (choirBacking) {
      backingGain = outputGain(context, mix.backing);
      cancelBacking = scheduleChoirBacking(context, choirBacking, start, backingGain, () => fail('audioFailure'));
    }
  })().catch(() => fail('audioFailure'));
  return {
    stop: dispose,
    finish() {
      if (!active || finishing || !context || !worklet) return;
      finishing = true;
      clickGain?.disconnect();
      backingGain?.disconnect();
      // Include only the input delay after the click, measured on the output clock.
      const cutoff = context.currentTime - captureStart + Math.max(0, latency) / 1000;
      worklet.port.postMessage({ finishAt: Math.round(cutoff * context.sampleRate) });
    },
    setMix(next: CaptureMix) {
      if (next.backing !== mix.backing) setOutputLevel(backingGain, next.backing);
      if (next.metronome !== mix.metronome) setOutputLevel(clickGain, Number(next.metronome));
      mix = next;
    },
  };
}

export function playSustainedTonic(midi: number, volume: number, onError: () => void) {
  const context = new AudioContext();
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (context.state !== 'closed') void context.close().catch(() => {});
  };
  try {
    const oscillator = context.createOscillator(), gain = context.createGain();
    const output = outputGain(context, volume);
    const start = context.currentTime;
    oscillator.frequency.value = frequency(midi);
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(.075, start + .02);
    oscillator.connect(gain).connect(output);
    oscillator.start(start);
    void context.resume().catch(() => { if (!stopped) { stop(); onError(); } });
    return {
      context, stop,
      setPitch: (pitch: number) => oscillator.frequency.setTargetAtTime(frequency(pitch), context.currentTime, .01),
      setVolume: (volume: number) => setOutputLevel(output, volume),
    };
  } catch (error) {
    stop();
    throw error;
  }
}

function schedulePiano(context: BaseAudioContext, notes: PlaybackNote[], start: number, volume: number, output: AudioNode = context.destination) {
  const tone = context.createPeriodicWave(new Float32Array(7), Float32Array.of(0, 1, .34, .26, .14, .09, .045));
  for (const note of notes) {
    const pitches = targetPitches(note);
    const on = start + note.start, off = start + note.end, level = volume / Math.sqrt(pitches.length);
    for (const midi of pitches) {
      const oscillator = context.createOscillator(), gain = context.createGain();
      oscillator.setPeriodicWave(tone);
      oscillator.frequency.value = frequency(midi);
      gain.gain.setValueAtTime(0, on);
      gain.gain.linearRampToValueAtTime(level, on + Math.min(.007, (off - on) / 3));
      gain.gain.exponentialRampToValueAtTime(Math.max(.001, level * Math.exp(-(off - on) * 4)), off);
      gain.gain.exponentialRampToValueAtTime(.0001, off + .055);
      oscillator.connect(gain).connect(output);
      oscillator.start(on); oscillator.stop(off + .055);
    }
  }
}

export async function mixPianoAnswer(recording: Blob, notes: PlaybackNote[], voiceVolume: number, pianoVolume: number, duration: number, latencyMs: number) {
  // Input is the PCM WAV produced by beginCapture. Render on the recording's
  // sample clock so the native player's seek and speed controls keep the mix aligned.
  const data = new DataView(await recording.arrayBuffer());
  const sampleRate = data.getUint32(24, true), length = Math.round(duration * sampleRate);
  const offset = recordingOffsetFrames(sampleRate, latencyMs);
  const recordedLength = data.getUint32(40, true) / 2;
  const context = new OfflineAudioContext(1, length, sampleRate);
  const buffer = context.createBuffer(1, length, sampleRate);
  const samples = buffer.getChannelData(0);
  for (let index = 0; index < length && index + offset < recordedLength; index++) samples[index] = data.getInt16(44 + (index + offset) * 2, true) / 32768;
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(outputGain(context, .78 * voiceVolume));
  source.start();
  if (pianoVolume > 0) schedulePiano(context, notes, 0, .18, outputGain(context, pianoVolume));
  const mixed = await context.startRendering();
  return { buffer: mixed, file: waveFile([pcm16(mixed.getChannelData(0))], length, sampleRate) };
}

export function playNote(midi: number, onFinish: (failed: boolean) => void) {
  return playAnswerClip({ notes: [{ midi, start: 0, end: .6 }], level: 1 }, .655, onFinish);
}

export function playAnswerClip(clip: { buffer: AudioBuffer; offset: number } | { notes: PlaybackNote[]; level: number },
  duration: number, onFinish: (failed: boolean) => void,
  onPosition?: (elapsed: number) => void) {
  const context = new AudioContext();
  let active = true;
  let frame = 0;
  const stop = () => {
    if (!active) return;
    active = false;
    cancelAnimationFrame(frame);
    if (context.state !== 'closed') void context.close().catch(() => {});
  };
  const finish = (failed: boolean) => { if (active) { stop(); onFinish(failed); } };
  context.onstatechange = () => {
    if (context.state !== 'running' && frame) finish(true);
  };
  void context.resume().then(() => {
    if (!active) return;
    const start = context.currentTime + .04;
    if ('buffer' in clip) {
      const source = context.createBufferSource();
      source.buffer = clip.buffer;
      source.connect(context.destination);
      source.start(start, clip.offset, duration);
    } else if (clip.level > 0) {
      const gain = outputGain(context, clip.level);
      gain.gain.setValueAtTime(0, start + duration);
      schedulePiano(context, clip.notes, start, .23, gain);
    }
    const sentinel = context.createConstantSource();
    sentinel.offset.value = 0;
    sentinel.connect(context.destination);
    sentinel.onended = () => finish(false);
    sentinel.start(start);
    sentinel.stop(start + duration);
    if (onPosition) {
      const follow = () => {
        onPosition(Math.max(0, Math.min(duration, context.currentTime - start)));
        frame = requestAnimationFrame(follow);
      };
      follow();
    }
  }).catch(() => finish(true));
  return stop;
}
