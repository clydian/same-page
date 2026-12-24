import { Pause, Play } from 'lucide-react';
import type { Ref } from 'react';
import { useMessages } from '../../i18n';

export function PracticeReviewPlay({ ref, playing, label, secondary, disabled, preparing, onClick }: {
  ref?: Ref<HTMLButtonElement>;
  playing: boolean; label?: string; secondary: boolean; disabled?: boolean; preparing?: boolean;
  onClick: () => void;
}) {
  const t = useMessages('practice');
  const text = playing ? t('pause') : label ?? t('sight.latency.listen');
  return <button ref={ref} type="button" className={`${secondary ? 'secondary-button' : 'primary-button'} challenge-review-play`}
    disabled={disabled} aria-busy={preparing || undefined} aria-label={text} onClick={onClick}>
    {playing ? <Pause size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
    <span>{text}</span>
  </button>;
}
