import { Minus, Plus } from 'lucide-react';
import type { Ref } from 'react';
import { useMessages } from '../../i18n';
import { latencyStepMs } from './practice-delay';

export function LatencyStepper({ value, onChange, min, max, label, direction,
  displayValue = direction, stepLabels, sliderRef, disabled, showDirection }: {
  value: number; onChange: (n: number) => void; min: number; max: number; label: string; direction: string;
  displayValue?: string; stepLabels?: { decrease: string; increase: string }; sliderRef?: Ref<HTMLInputElement>;
  disabled?: boolean; showDirection?: boolean;
}) {
  const t = useMessages('practice');
  return <div className="challenge-latency-stepper" role="group" aria-label={label}>
    <button type="button" className="icon-button" aria-label={stepLabels?.decrease ?? t('sight.latency.less')}
      disabled={disabled || value <= min} onClick={() => onChange(Math.max(min, value - latencyStepMs))}>
      <Minus size={16} aria-hidden="true" />
    </button>
    {showDirection && <span className="challenge-latency-value" aria-hidden="true">{displayValue}</span>}
    <input ref={sliderRef} type="range" aria-label={label} aria-valuetext={direction} min={min} max={max} value={value} disabled={disabled}
      onChange={event => onChange(event.currentTarget.valueAsNumber)} />
    <button type="button" className="icon-button" aria-label={stepLabels?.increase ?? t('sight.latency.more')}
      disabled={disabled || value >= max} onClick={() => onChange(Math.min(max, value + latencyStepMs))}>
      <Plus size={16} aria-hidden="true" />
    </button>
  </div>;
}
