import { ChevronDown } from 'lucide-react';
import type { Ref } from 'react';
import { useRef, useState } from 'react';
import { useMessages } from '../../i18n';
import { commonMeters, denominators, groupingOptions, type Denominator, type Meter, type Subdivision } from './pattern';

type Props = {
  meter: Meter;
  groups: readonly number[];
  subdivision: Subdivision;
  subdivisions: readonly Subdivision[];
  onMeter: (meter: Meter) => void;
  onSubdivision: (subdivision: Subdivision) => void;
  tapControl: Ref<HTMLButtonElement>;
  onTapTempo: () => void;
};

const numerators = Array.from({ length: 16 }, (_, index) => index + 1);
const meterName = ({ numerator, denominator }: Meter) => `${numerator}/${denominator}`;

export function MeterControls({ meter, groups, subdivision, subdivisions, onMeter, onSubdivision, tapControl, onTapTempo }: Props) {
  const t = useMessages('practice');
  const [panel, setPanel] = useState<'custom' | 'subdivision' | null>(null);
  const [draft, setDraft] = useState(meter);
  const customControl = useRef<HTMLButtonElement>(null);
  const groupings = groupingOptions(draft);
  const grouping = draft.grouping ?? groupings[0];
  const compound = groups.every(group => group === 3);
  const meterLabel = meterName(meter);
  const isPreset = commonMeters.some(preset => meterName(preset) === meterLabel);

  return <div className="metronome-settings">
    <div className="metronome-segments metronome-presets" role="group" aria-label={t('standaloneMetronome.meter')}>
      {commonMeters.map(preset => <button key={meterName(preset)} type="button" aria-pressed={meterName(preset) === meterLabel}
        onClick={() => { onMeter(preset); setPanel(null); }}>
        {meterName(preset)}
      </button>)}
      <button ref={customControl} type="button" aria-label={t('standaloneMetronome.custom')}
        aria-expanded={panel === 'custom'} aria-controls="metronome-custom" data-selected={!isPreset || undefined}
        onClick={() => {
          if (panel !== 'custom') setDraft(meter);
          setPanel(panel === 'custom' ? null : 'custom');
        }}>
        {t('standaloneMetronome.customShort')}
      </button>
    </div>
    <div className="metronome-meter-value" aria-live="polite">
      {!isPreset && <><strong>{meterLabel}</strong>{groups.some(group => group > 1) && <span>{groups.join(' + ')}</span>}</>}
    </div>
    <form className="metronome-custom" id="metronome-custom" hidden={panel !== 'custom'}
      onSubmit={event => {
        event.preventDefault();
        onMeter({ ...draft, grouping });
        setPanel(null);
        customControl.current?.focus({ preventScroll: true });
      }}>
      <div className="metronome-custom-fields">
        <label><span id="metronome-numerator">{t('standaloneMetronome.numerator')}</span>
          <select aria-labelledby="metronome-numerator" value={draft.numerator}
            onChange={event => setDraft({ numerator: Number(event.target.value), denominator: draft.denominator })}>
            {numerators.map(value => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label><span id="metronome-denominator">{t('standaloneMetronome.denominator')}</span>
          <select aria-labelledby="metronome-denominator" value={draft.denominator}
            onChange={event => setDraft({ numerator: draft.numerator, denominator: Number(event.target.value) as Denominator })}>
            {denominators.map(value => <option key={value}>{value}</option>)}
          </select>
        </label>
        {grouping && <label className="metronome-grouping"><span id="metronome-grouping">{t('standaloneMetronome.grouping')}</span>
          <select aria-labelledby="metronome-grouping" value={grouping.join()}
            onChange={event => setDraft({ ...draft, grouping: groupings.find(option => option.join() === event.target.value) })}>
            {groupings.map(option => <option key={option.join()} value={option.join()}>{option.join(' + ')}</option>)}
          </select>
        </label>}
      </div>
      <button className="secondary-button" type="submit">{t('standaloneMetronome.applyMeter')}</button>
    </form>
    <div className="metronome-setting-actions">
      <button type="button" className="metronome-disclosure" aria-expanded={panel === 'subdivision'}
        aria-controls="metronome-subdivision" onClick={() => setPanel(panel === 'subdivision' ? null : 'subdivision')}>
        {t('standaloneMetronome.subdivision')}<ChevronDown size={16} aria-hidden="true" />
      </button>
      <button ref={tapControl} type="button" className="metronome-disclosure" onClick={onTapTempo}>
        {t('standaloneMetronome.tapTitle')}
      </button>
    </div>
    <div id="metronome-subdivision" className="metronome-segments metronome-subdivision"
      role="group" aria-label={t('standaloneMetronome.subdivision')} hidden={panel !== 'subdivision'}>
      {subdivisions.map(value => <button key={value} type="button" aria-pressed={subdivision === value}
        onClick={() => onSubdivision(value)}>
        {t(`standaloneMetronome.subdivisions.${value === 'written' && compound ? 'compound' : value}`)}
      </button>)}
    </div>
  </div>;
}
