import { Pause, Play, Square } from 'lucide-react';
import type { Ref } from 'react';
import { useMessages } from '../../i18n';

export function PracticeReviewPlay({ ref, playing, pause, secondary, disabled, preparing, onClick }: {
  ref?: Ref<HTMLButtonElement>;
  playing: boolean; pause?: boolean; secondary: boolean; disabled?: boolean; preparing?: boolean;
  onClick: () => void;
}) {
  const t = useMessages('practice');
  const interruptLabel = t(pause ? 'pause' : 'sight.stopReplay');
  const InterruptIcon = pause ? Pause : Square;
  return <button ref={ref} type="button" className={`${secondary ? 'secondary-button' : 'primary-button'} challenge-review-play`}
    disabled={disabled} aria-busy={preparing || undefined} aria-label={playing ? interruptLabel : t('sight.latency.listen')} onClick={onClick}>
    {playing ? <InterruptIcon size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
    <span className="practice-review-play-label" aria-hidden="true">
      <span data-inactive={playing || undefined}>{t('sight.latency.listen')}</span>
      <span data-inactive={!playing || undefined}>{interruptLabel}</span>
    </span>
  </button>;
}
