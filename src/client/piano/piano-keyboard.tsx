import { useLayoutEffect, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { useMessages } from '../../i18n';
import { keyboardRange } from './keyboard-range';
import type { PianoRow, usePianoVoices } from './use-piano-voices';

const activationKey = (key: string) => key === ' ' || key === 'Enter';
const noteAt = (element: Element | null) => element?.closest<HTMLButtonElement>('.piano-key')?.dataset.midi;

export function PianoKeyboard({ start, width, row, single, voices, marked }: {
  marked?: ReadonlySet<number>; start: number; width: number; row: PianoRow; single: boolean; voices: ReturnType<typeof usePianoVoices>;
}) {
  const t = useMessages('practice');
  const { first, last, keys } = keyboardRange(start, width);
  const [focused, setFocused] = useState<number>();
  const tabKey = keys.some(key => key.midi === focused) ? focused : keys[0].midi;

  // Removing the focused button can skip blur and send keyup to the document.
  // Pointer capture belongs to the row and survives the same range change.
  useLayoutEffect(() => voices.cancelHiddenKey(row, keys), [voices, row, keys]);

  function keyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (activationKey(event.key)) {
      event.preventDefault();
      if (!event.repeat) voices.press('keyboard', keys[index].midi, row);
      return;
    }
    const destination = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: keys.length - 1 }[event.key];
    if (destination === undefined) return;
    event.preventDefault();
    const midi = keys[Math.max(0, Math.min(keys.length - 1, destination))].midi;
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-midi="${midi}"]`)?.focus();
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    const midi = event.target instanceof Element ? noteAt(event.target) : undefined;
    if (midi === undefined || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    voices.press(event.pointerId, Number(midi), row);
  }

  return <div className="piano-keyboard" role="group"
    aria-label={t(single ? 'piano.keys' : row === 'upper' ? 'piano.upperKeys' : 'piano.lowerKeys', { first, last })}
    style={{ '--piano-key-width': `${100 / width}%` } as CSSProperties}
    onPointerDown={pointerDown} onPointerMove={event => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const target = document.elementFromPoint(event.clientX, event.clientY);
      const midi = event.currentTarget.contains(target) ? noteAt(target) : undefined;
      if (midi === undefined) voices.cancel(event.pointerId);
      else voices.press(event.pointerId, Number(midi), row);
    }} onPointerUp={event => voices.release(event.pointerId)}
    onPointerCancel={event => voices.cancel(event.pointerId)}
    onLostPointerCapture={event => voices.cancel(event.pointerId)}>
    {keys.map((key, index) => <button className="piano-key" type="button" key={key.midi} data-midi={key.midi}
      data-marked={marked?.has(key.midi) || undefined} data-black={key.black || undefined} data-active={voices.pressed[row].has(key.midi) || undefined}
      aria-label={key.name} tabIndex={key.midi === tabKey ? 0 : -1}
      style={{ left: `${key.position}%` }}
      onFocus={() => setFocused(key.midi)} onBlur={() => voices.cancel('keyboard')}
      onKeyDown={event => keyDown(event, index)} onKeyUp={event => {
        if (activationKey(event.key)) { event.preventDefault(); voices.release('keyboard'); }
      }} onClick={event => {
        if (event.detail === 0) { voices.press('keyboard', key.midi, row); voices.release('keyboard'); }
      }}>{key.black ? <span className="piano-black-face" aria-hidden="true" /> : key.midi % 12 === 0 && <span>{key.name}</span>}</button>)}
  </div>;
}
