import { FeedbackMessage } from '../components/feedback-message';
import { useFeedbackMessage } from '../components/use-feedback-message';
import { useMessages } from '../../i18n';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';

export type Timeline = { value: number; min?: number; max: number; step?: number; disabled: boolean; label(value: number): string; seek(value: number): void; preview?(value: number | null): void };

const thumbSize = 15;
const seekKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];

export function PlaybackTimeline({ timeline, isXml }: { timeline: Timeline; isXml: boolean }) {
  const t = useMessages('practice');
  const [draft, setDraft] = useState<number | null>(null);
  const feedback = useFeedbackMessage();
  const { setMessage, dismiss } = feedback;
  const surface = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const bubble = useRef<HTMLOutputElement>(null);
  const [halfWidth, setHalfWidth] = useState(72);
  const label = timeline.label(draft ?? timeline.value);
  useLayoutEffect(() => {
    if (bubble.current) setHalfWidth(bubble.current.getBoundingClientRect().width / 2 + 8);
  }, [label, draft]);

  const pending = useRef<number | null>(null);
  const interaction = useRef<'pointer' | 'keyboard' | 'cancelled' | null>(null);
  const pointer = useRef<{ id: number; referenceY: number } | null>(null);
  const min = timeline.min ?? 0;
  const step = timeline.step ?? 1;
  const span = timeline.max - min;
  const percent = span > 0 ? ((draft ?? timeline.value) - min) / span * 100 : 0;

  const preview = (value: number) => {
    if (pending.current === value) return;
    pending.current = value;
    setDraft(value);
    timeline.preview?.(value);
  };
  const cancel = () => {
    if (interaction.current === null || interaction.current === 'cancelled') return;
    pending.current = null;
    interaction.current = 'cancelled';
    setDraft(null);
    setMessage(t('seekCancelled'), { duration: 5000 });
    timeline.preview?.(null);
  };
  const commit = () => {
    const value = pending.current;
    pending.current = null;
    interaction.current = null;
    setDraft(null);
    if (value !== null && !timeline.disabled) timeline.seek(value);
    else timeline.preview?.(null);
  };

  const movePointer = (event: PointerEvent<HTMLDivElement>) => {
    const active = pointer.current;
    if (active?.id !== event.pointerId || interaction.current !== 'pointer') return;
    const offsetY = event.clientY - active.referenceY;
    // Use the track center for score scrubbing so the starting touch height
    // doesn't change where an upward cancellation begins.
    if (timeline.disabled || (isXml ? offsetY < -112 : Math.abs(offsetY) > 72)) {
      cancel();
      return;
    }
    const { left, width } = event.currentTarget.getBoundingClientRect();
    if (width <= thumbSize) {
      cancel();
      return;
    }
    const fraction = Math.max(0, Math.min(1, (event.clientX - left - thumbSize / 2) / (width - thumbSize)));
    const value = min + Math.round(fraction * span / step) * step;
    const rounded = Number(value.toPrecision(12));
    preview(rounded <= timeline.max ? rounded : Number((value - step).toPrecision(12)));
  };

  const startPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (pointer.current || timeline.disabled || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    input.current?.focus({ preventScroll: true });
    const bounds = event.currentTarget.getBoundingClientRect();
    pointer.current = { id: event.pointerId, referenceY: isXml ? bounds.top + bounds.height / 2 : event.clientY };
    dismiss();
    interaction.current = 'pointer';
    movePointer(event);
  };

  const finishPointer = (released: boolean) => {
    pointer.current = null;
    if (released && interaction.current === 'pointer') commit();
    else {
      cancel();
      interaction.current = null;
    }
  };
  const releasePointer = (event: PointerEvent<HTMLDivElement>) => {
    if (pointer.current?.id !== event.pointerId) return;
    movePointer(event);
    finishPointer(true);
  };
  const abortPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (pointer.current?.id === event.pointerId) finishPointer(false);
  };
  const abortOnWindowBlur = useEffectEvent(() => {
    const active = pointer.current;
    if (!active) return;
    finishPointer(false);
    if (surface.current?.hasPointerCapture(active.id)) surface.current.releasePointerCapture(active.id);
  });
  const clearPreview = useEffectEvent(() => timeline.preview?.(null));
  useEffect(() => {
    const blur = () => abortOnWindowBlur();
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('blur', blur);
      clearPreview();
    };
  }, []);

  const finishKeyboard = () => {
    if (pointer.current) return;
    if (interaction.current === 'keyboard') commit();
    else if (interaction.current === 'cancelled') interaction.current = null;
  };

  return <>
    <div ref={surface} className="practice-timeline-track" data-disabled={timeline.disabled || undefined}
      style={{ '--practice-progress': `${percent}%`, '--practice-thumb-size': `${thumbSize}px` } as CSSProperties}
      onPointerDown={startPointer} onPointerMove={movePointer} onPointerUp={releasePointer}
      onPointerCancel={abortPointer} onLostPointerCapture={abortPointer}
      onContextMenu={event => event.preventDefault()}>
      {draft !== null && <output ref={bubble} className="practice-timeline-preview" style={{ left: `clamp(${halfWidth}px, calc(${percent}% + ${10 - percent * .2}px), calc(100% - ${halfWidth}px))` }}>{label}</output>}
      <input ref={input} className="practice-timeline" aria-label={t('playbackProgress')} aria-valuetext={label}
        type="range" min={min} max={timeline.max} step={step} disabled={timeline.disabled} value={draft ?? timeline.value}
        onKeyDown={event => {
          if (!pointer.current && seekKeys.includes(event.key)) interaction.current = 'keyboard';
          if (event.key === 'Escape') cancel();
        }}
        onChange={event => {
          const value = event.currentTarget.valueAsNumber;
          if (interaction.current === null) timeline.seek(value);
          else if (interaction.current === 'keyboard') preview(value);
        }}
        onKeyUp={finishKeyboard} onBlur={finishKeyboard} />
    </div>
    <FeedbackMessage feedback={feedback} closeLabel={t('dismissSeekNotice')} />
  </>;
}
