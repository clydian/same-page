import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PlaybackTimeline } from './playback-timeline';

afterEach(cleanup);

function pointerTarget(input: HTMLElement) {
  const track = input.parentElement!;
  vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 78, 115, 44));
  Object.assign(track, { setPointerCapture: vi.fn(), hasPointerCapture: () => false });
  return track;
}

const primary = { pointerId: 1, isPrimary: true, pointerType: 'touch', clientY: 82 };

it('previews a single pointer and commits its release outside the slider with the latest seek', () => {
  const first = vi.fn(), seek = vi.fn(), preview = vi.fn();
  const timeline = { value: 0, max: 10, disabled: false, label: String, seek: first, preview };
  const { rerender } = render(<PlaybackTimeline timeline={timeline} isXml />);
  const input = screen.getByRole('slider');
  const track = pointerTarget(input);
  fireEvent.pointerDown(track, { ...primary, clientX: 8 });
  fireEvent.pointerMove(track, { ...primary, clientX: 38, clientY: 15 });
  expect(preview).toHaveBeenLastCalledWith(3);
  fireEvent.pointerCancel(track, { pointerId: 2 });
  expect(input).toHaveValue('3');
  expect(first).not.toHaveBeenCalled();

  rerender(<PlaybackTimeline timeline={{ ...timeline, seek }} isXml />);
  fireEvent.pointerUp(track, { ...primary, clientX: 78, clientY: 250 });
  fireEvent.lostPointerCapture(track, primary);
  expect(first).not.toHaveBeenCalled();
  expect(seek).toHaveBeenCalledExactlyOnceWith(7);
  expect(track.querySelector('output')).toBeNull();
});

it('shows the target label and cancels a clear upward drag without seeking', () => {
  const seek = vi.fn();
  render(<PlaybackTimeline timeline={{ value: 0, max: 10, disabled: false, label: value => `第 ${value + 1} 小节`, seek }} isXml />);
  const input = screen.getByRole('slider');
  const track = pointerTarget(input);
  fireEvent.pointerDown(track, { ...primary, clientX: 88 });
  expect(screen.getByRole('status')).toHaveTextContent('第 9 小节');
  expect(input).toHaveAttribute('aria-valuetext', '第 9 小节');
  fireEvent.pointerMove(track, { ...primary, clientX: 88, clientY: -20 });
  fireEvent.pointerUp(track, { ...primary, clientX: 99 });
  expect(seek).not.toHaveBeenCalled();
  expect(track.querySelector('output')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('已取消跳转，播放位置未改变');
  fireEvent.click(screen.getByRole('button', { name: '关闭跳转提示' }));
  expect(screen.queryByText('已取消跳转，播放位置未改变')).not.toBeInTheDocument();
});

it('keeps native keyboard and assistive slider actions', () => {
  const seek = vi.fn();
  render(<PlaybackTimeline timeline={{ value: 2, max: 10, disabled: false, label: String, seek }} isXml />);
  const input = screen.getByRole('slider');
  fireEvent.keyDown(input, { key: 'ArrowRight' });
  fireEvent.change(input, { target: { value: '3' } });
  expect(seek).not.toHaveBeenCalled();
  fireEvent.keyUp(input, { key: 'ArrowRight' });
  expect(seek).toHaveBeenCalledExactlyOnceWith(3);

  seek.mockClear();
  fireEvent.keyDown(input, { key: 'ArrowRight' });
  fireEvent.change(input, { target: { value: '4' } });
  fireEvent.keyDown(input, { key: 'Escape' });
  fireEvent.keyUp(input, { key: 'ArrowRight' });
  expect(seek).not.toHaveBeenCalled();
  expect(input).toHaveValue('2');
  fireEvent.change(input, { target: { value: '5' } });
  expect(seek).toHaveBeenCalledExactlyOnceWith(5);
});

it('uses the active loop as the full timeline extent', () => {
  const seek = vi.fn();
  render(<PlaybackTimeline timeline={{ value: 3, min: 2, max: 4, disabled: false, label: String, seek }} isXml />);
  const input = screen.getByRole('slider');
  expect(input).toHaveAttribute('min', '2');
  expect(input).toHaveAttribute('max', '4');
  const track = pointerTarget(input);
  expect(track.style.getPropertyValue('--practice-progress')).toBe('50%');
  fireEvent.pointerDown(track, { ...primary, clientX: 110 });
  fireEvent.pointerUp(track, { ...primary, clientX: 110 });
  expect(seek).toHaveBeenCalledExactlyOnceWith(4);
});

it.each(['Escape', 'blur', 'pointercancel', 'lostpointercapture'])('clears an interrupted pointer gesture (%s)', reason => {
  const seek = vi.fn(), preview = vi.fn();
  render(<PlaybackTimeline timeline={{ value: 2, max: 10, disabled: false, label: String, seek, preview }} isXml />);
  const input = screen.getByRole('slider');
  const track = pointerTarget(input);
  fireEvent.pointerDown(track, { ...primary, clientX: 88 });
  fireEvent.blur(input);
  expect(preview).toHaveBeenLastCalledWith(8);
  if (reason === 'Escape') fireEvent.keyDown(input, { key: reason });
  else if (reason === 'blur') fireEvent.blur(window);
  else if (reason === 'pointercancel') fireEvent.pointerCancel(track, primary);
  else fireEvent.lostPointerCapture(track, primary);
  fireEvent.pointerMove(track, { ...primary, clientX: 98 });
  fireEvent.pointerUp(track, { ...primary, clientX: 98 });
  expect(seek).not.toHaveBeenCalled();
  expect(preview).toHaveBeenLastCalledWith(null);
  expect(input).toHaveValue('2');
  fireEvent.pointerDown(track, { ...primary, clientX: 48 });
  fireEvent.pointerUp(track, { ...primary, clientX: 48 });
  expect(seek).toHaveBeenCalledExactlyOnceWith(4);
});

it('keeps fractional steps and vertical cancellation for the audio timeline', () => {
  const seek = vi.fn();
  render(<PlaybackTimeline timeline={{ value: 0, max: 10.08, step: .1, disabled: false, label: String, seek }} isXml={false} />);
  const track = pointerTarget(screen.getByRole('slider'));
  fireEvent.pointerDown(track, { ...primary, clientX: 88 });
  fireEvent.pointerUp(track, { ...primary, clientX: 100, clientY: 175 });
  expect(seek).not.toHaveBeenCalled();
  fireEvent.pointerDown(track, { ...primary, clientX: 88 });
  fireEvent.pointerUp(track, { ...primary, clientX: 110 });
  expect(seek).toHaveBeenCalledExactlyOnceWith(10);
});
