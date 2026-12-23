import { afterEach, expect, it, vi } from 'vitest';
import { requestMicrophone, requestRecordingMicrophone } from './microphone';

afterEach(() => vi.unstubAllGlobals());

it('releases a late grant without stopping the next recording', async () => {
  let grant!: () => void;
  const pending = new Promise<void>(resolve => { grant = resolve; });
  const late = [{ stop: vi.fn() }, { stop: vi.fn() }];
  const live = { stop: vi.fn() };
  const getUserMedia = vi.fn().mockReturnValueOnce(pending.then(() => ({ getTracks: () => late })))
    .mockResolvedValueOnce({ getTracks: () => [live] });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

  const cancelled = requestMicrophone();
  cancelled.stop();
  const next = requestMicrophone();
  await next.stream;
  grant();
  await expect(cancelled.stream).rejects.toMatchObject({ name: 'AbortError' });
  for (const track of late) expect(track.stop).toHaveBeenCalledOnce();
  expect(live.stop).not.toHaveBeenCalled();

  next.stop();
  next.stop();
  expect(live.stop).toHaveBeenCalledOnce();
});

it.each(['live', 'ended'])('reports a %s track interruption while the worklet is still loading', async readyState => {
  const track = Object.assign(new EventTarget(), { readyState, stop: vi.fn() });
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => stream } });
  const interrupted = vi.fn();
  const mic = requestRecordingMicrophone(new AbortController().signal);
  mic.signal.addEventListener('abort', interrupted);
  await mic.stream;
  if (readyState === 'live') track.dispatchEvent(new Event('ended'));
  expect(interrupted).toHaveBeenCalledOnce();
  mic.stop();
  track.dispatchEvent(new Event('ended'));
  expect(interrupted).toHaveBeenCalledOnce();
  expect(track.stop).toHaveBeenCalledOnce();
});
