import { afterEach, expect, it, vi } from 'vitest';
import { requestMicrophone } from './microphone';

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
