import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RhythmAudioRun } from './audio-run';

class TestAudioContext extends EventTarget {
  state: AudioContextState = 'suspended';

  resume = vi.fn(async () => { this.state = 'running'; });
  close = vi.fn(async () => {
    this.state = 'closed';
    this.dispatchEvent(new Event('statechange'));
  });
}

const platformAudioSession = { type: 'auto' };

beforeEach(() => {
  platformAudioSession.type = 'auto';
  vi.stubGlobal('AudioContext', TestAudioContext);
  vi.stubGlobal('navigator', { audioSession: platformAudioSession });
});
afterEach(() => vi.unstubAllGlobals());

it('retires a pending start without affecting the next audio run', async () => {
  const interrupted = vi.fn();
  const cancelled = new RhythmAudioRun(interrupted);
  let resolveLoad!: (value: string) => void;
  const load = new Promise<string>(resolve => { resolveLoad = resolve; });
  const lateStart = vi.fn();
  const pending = cancelled.prepare(() => load, lateStart);
  expect(cancelled.context.resume).toHaveBeenCalledTimes(1);

  cancelled.close();
  const next = new RhythmAudioRun(vi.fn());
  const start = vi.fn();
  await next.prepare(async () => 'ready', start);
  resolveLoad('late');
  await pending;
  cancelled.interrupt();
  cancelled.close();

  expect(start).toHaveBeenCalledWith('ready');
  expect(lateStart).not.toHaveBeenCalled();
  expect(interrupted).not.toHaveBeenCalled();
  expect(cancelled.context.close).toHaveBeenCalledTimes(1);
  expect(next.context.state).toBe('running');
  expect(platformAudioSession.type).toBe('playback');
  next.close();
  expect(platformAudioSession.type).toBe('auto');
});

it('stops scheduled work and ignores queued callbacks after interruption', async () => {
  const requestFrame = vi.fn<(draw: FrameRequestCallback) => number>(() => 4);
  const cancelFrame = vi.fn();
  vi.stubGlobal('requestAnimationFrame', requestFrame);
  vi.stubGlobal('cancelAnimationFrame', cancelFrame);

  const interrupted = vi.fn(() => run.close());
  const run = new RhythmAudioRun(interrupted);
  const stop = vi.fn();
  const draw = vi.fn();
  await run.prepare(async () => null, () => {
    run.own(stop);
    run.animate(draw);
  });
  const context = run.context as unknown as TestAudioContext;
  context.state = 'suspended';
  context.dispatchEvent(new Event('statechange'));
  context.dispatchEvent(new Event('statechange'));
  requestFrame.mock.calls[0][0](1);
  const lateStop = vi.fn();
  run.own(lateStop);

  expect(interrupted).toHaveBeenCalledTimes(1);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(lateStop).toHaveBeenCalledTimes(1);
  expect(cancelFrame).toHaveBeenCalledWith(4);
  expect(context.close).toHaveBeenCalledTimes(1);
  expect(draw).not.toHaveBeenCalled();
});

it('ignores a future output timestamp but preserves output lag when timing an attack', () => {
  vi.stubGlobal('performance', { now: () => 1000 });
  const run = new RhythmAudioRun(vi.fn());
  Object.assign(run.context, { currentTime: 1, getOutputTimestamp: () => ({ contextTime: 1, performanceTime: 4000 }) });
  expect(run.clockOrigin(1.25)).toBe(1250);
  run.context.getOutputTimestamp = () => ({ contextTime: .85, performanceTime: 1000 });
  expect(run.clockOrigin(1.25)).toBe(1400);
  run.close();
});
