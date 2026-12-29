import { playbackAudioSession } from '@same-page/player/playback-audio-session';

export class RhythmAudioRun {
  readonly context: AudioContext;
  private readonly session = playbackAudioSession();
  private readonly lifetime = new AbortController();
  private readonly stops: (() => void)[] = [];
  private frame?: number;

  // Acquire and resume in the same user gesture as the caller's start action.
  constructor(private readonly onInterrupt: () => void) {
    this.session.request();
    try {
      this.context = new AudioContext();
    } catch (error) {
      this.session.release();
      throw error;
    }
  }

  private get active() {
    return !this.lifetime.signal.aborted;
  }

  async prepare<T>(load: () => Promise<T>, start: (resources: T) => void) {
    const [, resources] = await Promise.all([this.context.resume(), load()]);
    if (!this.active) return;
    if (this.context.state !== 'running') throw new Error('rhythm_audio_unavailable');
    this.context.addEventListener('statechange', () => {
      if (this.context.state !== 'running') this.interrupt();
    }, { signal: this.lifetime.signal });
    start(resources);
  }

  interrupt = () => {
    if (this.active) this.onInterrupt();
  };

  own(stop?: () => void) {
    if (!stop) return;
    if (this.active) this.stops.push(stop);
    else stop();
  }

  // The timestamp describes a frame already heard. A lagging contextTime
  // can be real output latency, but a future performanceTime is unusable.
  outputTimestamp() {
    const { performanceTime, contextTime } = this.context.getOutputTimestamp?.() ?? {};
    if (performanceTime && contextTime !== undefined && performanceTime <= performance.now()) {
      return { performanceTime, contextTime };
    }
  }

  clockOrigin(startAt: number) {
    const stamp = this.outputTimestamp();
    return stamp
      ? stamp.performanceTime + (startAt - stamp.contextTime) * 1000
      : performance.now() + (startAt - this.context.currentTime) * 1000;
  }

  animate(update: (now: number) => void) {
    const frame = (now: number) => {
      if (!this.active) return;
      update(now);
      if (this.active) this.frame = requestAnimationFrame(frame);
    };
    if (this.active) this.frame = requestAnimationFrame(frame);
  }

  close() {
    if (!this.active) return;
    this.lifetime.abort();
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    for (const stop of this.stops) stop();
    this.stops.length = 0;
    if (this.context.state !== 'closed') void this.context.close().catch(() => undefined);
    this.session.release();
  }
}
