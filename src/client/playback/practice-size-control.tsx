import { useState } from 'react';
import { Label, Slider, SliderOutput, SliderThumb, SliderTrack } from 'react-aria-components';

export function PracticeSizeControl({ label, value, minValue, maxValue, step, formatOptions, disabled, onChange }: {
  label: string;
  value: number;
  minValue: number;
  maxValue: number;
  step: number;
  formatOptions?: Intl.NumberFormatOptions;
  disabled: boolean;
  onChange(value: number): void;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  return <Slider className="practice-size-slider" minValue={minValue} maxValue={maxValue} step={step} value={draft ?? value} isDisabled={disabled} formatOptions={formatOptions}
    onChange={setDraft} onChangeEnd={next => { setDraft(null); onChange(next); }}>
    <div className="practice-control-label"><Label>{label}</Label><SliderOutput className="practice-control-value" /></div>
    <SliderTrack className="practice-size-track">
      {({ state }) => <>
        <div className="practice-size-fill" style={{ width: `${state.getThumbPercent(0) * 100}%` }} />
        <SliderThumb className="practice-size-thumb" />
      </>}
    </SliderTrack>
  </Slider>;
}
