import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { useMessages } from '../../i18n';
import { commonMeters, denominators, groupingOptions, type Denominator, type Meter, type Subdivision } from './pattern';

type Props = {
  meter: Meter;
  groups: readonly number[];
  subdivision: Subdivision;
  subdivisions: readonly Subdivision[];
  onMeter: (meter: Meter) => void;
  onSubdivision: (subdivision: Subdivision) => void;
};

const numerators = Array.from({ length: 16 }, (_, index) => index + 1);
const meterName = ({ numerator, denominator }: Meter) => `${numerator}/${denominator}`;

export function MeterControls({ meter, groups, subdivision, subdivisions, onMeter, onSubdivision }: Props) {
  const t = useMessages('practice');
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState(meter);
  const options = groupingOptions(draft);
  const grouping = draft.grouping ?? options[0];
  const compound = groups.every(group => group === 3);

  return <section className="metronome-card metronome-meter" aria-labelledby="metronome-meter">
    <div className="metronome-card-heading">
      <h2 id="metronome-meter">{t('standaloneMetronome.meter')}</h2>
      <span className="metronome-meter-value" aria-live="polite">
        <strong>{meterName(meter)}</strong>
        {groups.some(group => group > 1) && <span>{groups.join(' + ')}</span>}
      </span>
    </div>
    <div className="metronome-presets" role="group" aria-labelledby="metronome-meter">
      {commonMeters.map(preset => <button key={meterName(preset)} type="button" className="secondary-button"
        aria-pressed={meterName(preset) === meterName(meter)} onClick={() => { onMeter(preset); setExpanded(false); }}>
        {meterName(preset)}
      </button>)}
    </div>
    <button type="button" className="secondary-button metronome-custom-toggle" aria-expanded={expanded}
      aria-controls="metronome-custom" onClick={() => {
        if (!expanded) setDraft(meter);
        setExpanded(!expanded);
      }}>
      {t('standaloneMetronome.custom')}<ChevronDown size={16} aria-hidden="true" />
    </button>
    <form className="metronome-custom" id="metronome-custom" hidden={!expanded}
      onSubmit={event => { event.preventDefault(); onMeter({ ...draft, grouping }); }}>
      <div className="metronome-custom-fields">
        <label><span id="metronome-numerator">{t('standaloneMetronome.numerator')}</span>
          <select aria-labelledby="metronome-numerator" value={draft.numerator}
          onChange={event => setDraft({ numerator: Number(event.target.value), denominator: draft.denominator })}>
          {numerators.map(value => <option key={value}>{value}</option>)}
        </select></label>
        <label><span id="metronome-denominator">{t('standaloneMetronome.denominator')}</span>
          <select aria-labelledby="metronome-denominator" value={draft.denominator}
          onChange={event => setDraft({ numerator: draft.numerator, denominator: Number(event.target.value) as Denominator })}>
          {denominators.map(value => <option key={value}>{value}</option>)}
        </select></label>
        {grouping && <label className="metronome-grouping"><span id="metronome-grouping">{t('standaloneMetronome.grouping')}</span>
          <select aria-labelledby="metronome-grouping" value={grouping.join()}
          onChange={event => setDraft({ ...draft, grouping: options.find(option => option.join() === event.target.value) })}>
          {options.map(option => <option key={option.join()} value={option.join()}>{option.join(' + ')}</option>)}
        </select></label>}
      </div>
      <button className="secondary-button" type="submit">{t('standaloneMetronome.applyMeter')}</button>
    </form>
    <div className="metronome-subdivision">
      <h2 id="metronome-subdivision">{t('standaloneMetronome.subdivision')}</h2>
      <div className="metronome-subdivision-options" role="group" aria-labelledby="metronome-subdivision">
        {subdivisions.map(value => <button key={value} type="button" className="secondary-button"
          aria-pressed={subdivision === value} onClick={() => onSubdivision(value)}>
          {t(`standaloneMetronome.subdivisions.${value === 'written' && compound ? 'compound' : value}`)}
        </button>)}
      </div>
    </div>
  </section>;
}
