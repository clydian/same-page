import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PracticeAdjustmentHeader } from './practice-result';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it.each([false, true])('focuses the adjustment heading unless a control already took focus (early input: %s)', early => {
  vi.useFakeTimers();
  render(<section data-adjusting>
    <PracticeAdjustmentHeader onBack={vi.fn()} />
    <input type="range" />
  </section>);
  const slider = screen.getByRole('slider');
  if (early) slider.focus();
  vi.advanceTimersToNextFrame();
  expect(early ? slider : screen.getByRole('heading')).toHaveFocus();
});
