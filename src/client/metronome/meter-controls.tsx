import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { useMessages } from '../../i18n';
import { commonMeters, denominators, groupingOptions, type Denominator, type Meter, type Subdivision } from './pattern';
import { TapTempoPanel } from './tap-tempo-panel';

type Props = {
  meter: Meter;
  groups: readonly number[];
  subdivision: Subdivision;
  subdivisions: readonly Subdivision[];
  onMeter: (meter: Meter) => void;
  onSubdivision: (subdivision: Subdivision) => void;
  tapUnit?: string;
  onTempo: (bpm: number) => void;
};

const numerators = Array.from({ length: 16 }, (_, index) => index + 1);
const options = ['subdivision', 'custom', 'tapTitle'] as const;
const meterName = ({ numerator, denominator }: Meter) => `${numerator}/${denominator}`;

export function MeterControls({ meter, groups, subdivision, subdivisions, onMeter, onSubdivision, tapUnit, onTempo }: Props) {
  const t = useMessages('practice');
  const [expanded, setExpanded] = useState(false);
  const [panel, setPanel] = useState<typeof options[number]>('subdivision');
  const [draft, setDraft] = useState(meter);
  const groupings = groupingOptions(draft);
  const grouping = draft.grouping ?? groupings[0];
  const compound = groups.every(group => group === 3);
  const meterLabel = meterName(meter);
  const isPreset = commonMeters.some(preset => meterName(preset) === meterLabel);

  return <div className="metronome-settings">
    <div className="metronome-segments metronome-presets" role="group" aria-label={t('standaloneMetronome.meter')}>
      {commonMeters.map(preset => <button key={meterName(preset)} type="button" aria-pressed={meterName(preset) === meterLabel}
        onClick={() => { onMeter(preset); setDraft(preset); setExpanded(false); }}>
        {meterName(preset)}
      </button>)}
    </div>
    <div className="metronome-meter-value" aria-live="polite">
      {!isPreset && <><strong>{meterLabel}</strong>{groups.some(group => group > 1) && <span>{groups.join(' + ')}</span>}</>}
    </div>
    <button type="button" className="metronome-disclosure" aria-expanded={expanded}
      aria-controls="metronome-advanced" onClick={() => setExpanded(!expanded)}>
      {t('standaloneMetronome.advanced')}<ChevronDown size={16} aria-hidden="true" />
    </button>
    <div className="metronome-advanced" id="metronome-advanced" hidden={!expanded}>
      <div className="metronome-segments" role="group" aria-label={t('standaloneMetronome.advanced')}>
        {options.map(option => <button key={option} type="button" aria-pressed={panel === option}
          aria-controls={`metronome-option-${option}`} onClick={() => setPanel(option)}>
          {t(`standaloneMetronome.${option}`)}
        </button>)}
      </div>
      <div id="metronome-option-subdivision" className="metronome-segments metronome-subdivision"
        role="group" aria-label={t('standaloneMetronome.subdivision')} hidden={panel !== 'subdivision'}>
        {subdivisions.map(value => <button key={value} type="button" aria-pressed={subdivision === value}
          onClick={() => onSubdivision(value)}>
          {t(`standaloneMetronome.subdivisions.${value === 'written' && compound ? 'compound' : value}`)}
        </button>)}
      </div>
      <form className="metronome-custom" id="metronome-option-custom" hidden={panel !== 'custom'}
        onSubmit={event => { event.preventDefault(); onMeter({ ...draft, grouping }); }}>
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
      <div id="metronome-option-tapTitle" hidden={panel !== 'tapTitle'}>
        <TapTempoPanel tapUnit={tapUnit} onApply={onTempo} />
      </div>
    </div>
  </div>;
}
