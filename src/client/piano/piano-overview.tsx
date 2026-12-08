import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useRef, type PointerEvent } from 'react';
import { useMessages } from '../../i18n';
import { keyboardRange, octaveWidth, whiteKeys } from './keyboard-range';

const total = whiteKeys.length;
const overview = keyboardRange(0, total).keys;

type Band = { start: number; row: 'lower' | 'upper' };

export function PianoOverview({ start, width, bands, onChange }: {
  start: number; width: number; bands: readonly Band[]; onChange: (start: number) => void;
}) {
  const t = useMessages('practice');
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<{ id: number; offset: number } | null>(null);
  const span = width * bands.length;
  const max = total - span;
  const range = keyboardRange(start, span);
  const moveTo = (next: number) => onChange(Math.max(0, Math.min(max, Math.round(next))));
  const pointerPosition = (event: PointerEvent<HTMLDivElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    return (event.clientX - left) / width * total;
  };

  return <div className="piano-navigation">
    <button type="button" className="piano-step" aria-label={t('piano.lowerOctave')}
      disabled={start === 0} onClick={() => moveTo(start - octaveWidth)}><ChevronLeft size={19} aria-hidden="true" /></button>
    <div className="piano-map" onPointerDown={event => {
      if (drag.current || event.button !== 0) return;
      event.preventDefault();
      if (event.pointerType === 'mouse') input.current?.focus({ preventScroll: true });
      const point = pointerPosition(event);
      const offset = point >= start && point < start + span ? point - start : span / 2;
      drag.current = { id: event.pointerId, offset };
      event.currentTarget.setPointerCapture(event.pointerId);
      moveTo(point - offset);
    }} onPointerMove={event => {
      if (drag.current?.id === event.pointerId) moveTo(pointerPosition(event) - drag.current.offset);
    }} onLostPointerCapture={event => {
      if (drag.current?.id === event.pointerId) drag.current = null;
    }}>
      <div className="piano-map-keys" aria-hidden="true">
        {overview.map(key => <i key={key.midi} data-black={key.black || undefined}
          data-in-range={(key.whiteIndex >= start && key.whiteIndex < start + span) || undefined}
          style={{ left: `${key.position}%` }} />)}
        {bands.map(band => <i className="piano-map-band" data-row={band.row} key={band.row}
          style={{ left: `${band.start / total * 100}%`, width: `${width / total * 100}%` }} />)}
      </div>
      <input ref={input} type="range" min={0} max={max} value={start} onChange={event => moveTo(event.target.valueAsNumber)}
        aria-label={t('piano.range')} aria-valuetext={`${range.first}–${range.last}`} />
    </div>
    <button type="button" className="piano-step" aria-label={t('piano.higherOctave')}
      disabled={start === max} onClick={() => moveTo(start + octaveWidth)}><ChevronRight size={19} aria-hidden="true" /></button>
  </div>;
}
