import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { useRef, type PointerEvent } from 'react';
import { useMessages } from '../../i18n';
import { keyboardRange, octaveWidth, whiteKeys } from './keyboard-range';
import type { PianoRow } from './use-piano-voices';

const total = whiteKeys.length;
const overview = keyboardRange(0, total).keys;

export function PianoOverview({ start, width, row, single, onChange }: {
  start: number; width: number; row: PianoRow; single: boolean; onChange: (start: number) => void;
}) {
  const t = useMessages('practice');
  const drag = useRef<{ id: number; offset: number } | null>(null);
  const max = total - width;
  const range = keyboardRange(start, width);
  const moveTo = (next: number) => onChange(Math.max(0, Math.min(max, Math.round(next))));
  // The input's local x axis follows both the piano surface and the opposing duet row.
  const pointerPosition = (event: PointerEvent<HTMLInputElement>) =>
    event.nativeEvent.offsetX / event.currentTarget.clientWidth * total;

  return <div className="piano-navigation">
    <button type="button" className="piano-step" aria-label={t('piano.lowerOctave')} title={t('piano.lowerOctave')}
      disabled={start === 0} onClick={() => moveTo(start - octaveWidth)}><ChevronsLeft size={20} aria-hidden="true" /></button>
    <button type="button" className="piano-step" aria-label={t('piano.lowerKey')} title={t('piano.lowerKey')}
      disabled={start === 0} onClick={() => moveTo(start - 1)}><ChevronLeft size={18} aria-hidden="true" /></button>
    <div className="piano-map">
      <div className="piano-map-keys" aria-hidden="true">
        {overview.map(key => <i key={key.midi} data-black={key.black || undefined}
          data-in-range={(key.whiteIndex >= start && key.whiteIndex < start + width) || undefined}
          style={{ left: `${key.position}%` }} />)}
        <i className="piano-map-band" style={{ left: `${start / total * 100}%`, width: `${width / total * 100}%` }} />
      </div>
      <input type="range" min={0} max={max} value={start} onChange={event => moveTo(event.target.valueAsNumber)}
        aria-label={t(single ? 'piano.range' : row === 'upper' ? 'piano.upperRange' : 'piano.lowerRange')}
        aria-valuetext={`${range.first}–${range.last}`}
        onPointerDown={event => {
          if (drag.current || event.button !== 0) return;
          event.preventDefault();
          if (event.pointerType === 'mouse') event.currentTarget.focus({ preventScroll: true });
          const point = pointerPosition(event);
          const offset = point >= start && point < start + width ? point - start : width / 2;
          drag.current = { id: event.pointerId, offset };
          event.currentTarget.setPointerCapture(event.pointerId);
          moveTo(point - offset);
        }} onPointerMove={event => {
          if (drag.current?.id === event.pointerId) moveTo(pointerPosition(event) - drag.current.offset);
        }} onLostPointerCapture={event => {
          if (drag.current?.id === event.pointerId) drag.current = null;
        }} />
    </div>
    <button type="button" className="piano-step" aria-label={t('piano.higherKey')} title={t('piano.higherKey')}
      disabled={start === max} onClick={() => moveTo(start + 1)}><ChevronRight size={18} aria-hidden="true" /></button>
    <button type="button" className="piano-step" aria-label={t('piano.higherOctave')} title={t('piano.higherOctave')}
      disabled={start === max} onClick={() => moveTo(start + octaveWidth)}><ChevronsRight size={20} aria-hidden="true" /></button>
  </div>;
}
