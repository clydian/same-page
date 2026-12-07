import { Play, Square } from 'lucide-react';
import type { Ref } from 'react';
import { useMessages } from '../../i18n';

export function PracticeReviewPlay({ ref, playing, secondary, disabled, preparing, onClick }: {
  ref?: Ref<HTMLButtonElement>;
  playing: boolean; secondary: boolean; disabled?: boolean; preparing?: boolean;
  onClick: () => void;
}) {
  const t = useMessages('practice');
  return <button ref={ref} type="button" className={`${secondary ? 'secondary-button' : 'primary-button'} challenge-review-play`}
    disabled={disabled} aria-busy={preparing || undefined} aria-label={t(playing ? 'sight.stopReplay' : 'sight.latency.listen')} onClick={onClick}>
    {playing ? <Square size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
    <span className="practice-review-play-label" aria-hidden="true">
      <span data-inactive={playing || undefined}>{t('sight.latency.listen')}</span>
      <span data-inactive={!playing || undefined}>{t('sight.stopReplay')}</span>
    </span>
  </button>;
}
