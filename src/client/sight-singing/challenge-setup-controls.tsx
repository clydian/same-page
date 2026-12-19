import { ChevronDown, Minus, Plus, UserRound, type LucideIcon } from 'lucide-react';
import { useMessages } from '../../i18n';
import { sightSingingSpeeds } from '../../shared/sight-singing-results';

export type ChallengeSpeed = typeof sightSingingSpeeds[number];

export function ChallengePartControl({ label, value, options, onChange }: {
  label: string; value: string; options: { id: string; label: string; tag?: string }[]; onChange: (id: string) => void;
}) {
  const display = ({ tag, label }: (typeof options)[number]) => tag && tag !== label ? tag + ' · ' + label : label;
  const current = options.find(option => option.id === value);
  return <label className="challenge-part-control challenge-option">
    <UserRound size={18} aria-hidden="true" />
    <span>{current && display(current)}</span>
    <ChevronDown size={16} aria-hidden="true" />
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {options.map(option => <option key={option.id} value={option.id}>{display(option)}</option>)}
    </select>
  </label>;
}

export function ChallengeSpeedControl({ speed, onChange }: { speed: ChallengeSpeed; onChange: (speed: ChallengeSpeed) => void }) {
  const t = useMessages('practice');
  const index = sightSingingSpeeds.indexOf(speed);
  return <div className="challenge-speed challenge-option" role="group" aria-label={t('playbackSpeed')}>
    <button type="button" aria-label={t('sight.slowerSpeed')} disabled={index === 0} onClick={() => onChange(sightSingingSpeeds[index - 1])}>
      <Minus size={18} aria-hidden="true" />
    </button>
    <output aria-label={t('playbackSpeed')}>{speed.toFixed(2)}×</output>
    <button type="button" aria-label={t('sight.fasterSpeed')} disabled={index === sightSingingSpeeds.length - 1} onClick={() => onChange(sightSingingSpeeds[index + 1])}>
      <Plus size={18} aria-hidden="true" />
    </button>
  </div>;
}

export function ChallengeAudioToggle({ label, icon: Icon, pressed, disabled, onClick }: {
  label: string; icon: LucideIcon; pressed: boolean; disabled?: boolean; onClick: () => void;
}) {
  return <button type="button" className="challenge-option challenge-toggle" aria-label={label} title={label}
    aria-pressed={pressed} disabled={disabled} onClick={onClick}>
    <Icon size={18} aria-hidden="true" /><span>{label}</span>
  </button>;
}
