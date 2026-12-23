import { afterEach, expect, it, vi } from 'vitest';
import { watchCapture } from './capture-progress';

afterEach(() => { vi.useRealTimers(); });

it('allows a slow take to finish while audio arrives and detects an actual stall', () => {
  vi.useFakeTimers();
  const stalled = vi.fn();
  const watch = watchCapture(3000, stalled);
  vi.advanceTimersByTime(3000);
  for (let i = 0; i < 6; i++) {
    vi.advanceTimersByTime(4000);
    watch.progress();
  }
  vi.advanceTimersByTime(4999);
  expect(stalled).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(stalled).toHaveBeenCalledOnce();
});

it('allows the count-in and cancels monitoring on stop', () => {
  vi.useFakeTimers();
  const stalled = vi.fn();
  const watch = watchCapture(6000, stalled);
  vi.advanceTimersByTime(6000);
  watch.stop();
  vi.advanceTimersByTime(20000);
  expect(stalled).not.toHaveBeenCalled();
});
