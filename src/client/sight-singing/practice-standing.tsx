import { Trophy } from 'lucide-react';
import { useEffect, useRef, type RefObject } from 'react';
import { useMessages } from '../../i18n';
import { useSightSingingScoreFormat } from './format-score';
import type { PracticeStanding } from './practice-ranking';

export function RankBadge({ place, tied }: { place: number; tied: boolean }) {
  const t = useMessages('practice');
  return <span className="challenge-rank" data-place={place}>
    <span aria-hidden="true">{place}</span>
    <span className="visually-hidden">{t(tied ? 'sight.rankTied' : 'sight.rankPlace', { place })}</span>
  </span>;
}

export function PracticeStandingPreview({ standing, target, onComplete }: {
  standing?: PracticeStanding; target: RefObject<HTMLButtonElement | null>; onComplete: () => void;
}) {
  const t = useMessages('practice');
  const formatScore = useSightSingingScoreFormat();
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!standing) return;
    let flight: Animation | undefined;
    const timer = window.setTimeout(() => {
      const from = card.current?.getBoundingClientRect();
      const button = target.current;
      const to = button?.getBoundingClientRect();
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !card.current || !from || !button || !to?.width) {
        onComplete();
        return;
      }
      const x = to.left + (to.width - from.width) / 2;
      const y = to.top + (to.height - from.height) / 2;
      flight = card.current.animate([
        { transform: 'none', opacity: 1 },
        { transform: `translate(${x - from.left}px, ${y - from.top}px) scale(.12)`, opacity: 0 },
      ], { duration: 360, easing: 'cubic-bezier(.32, .1, .25, 1)', fill: 'forwards' });
      flight.onfinish = () => {
        button.animate([{ boxShadow: '0 0 0 2px var(--brand)' },
          { boxShadow: '0 0 0 7px transparent' }], { duration: 420, easing: 'ease-out' });
        onComplete();
      };
    }, 5000);
    return () => { window.clearTimeout(timer); flight?.cancel(); };
  }, [standing, target, onComplete]);
  const rank = standing && t(standing.tied ? 'sight.rankTied' : 'sight.rankPlace', { place: standing.place });
  return <>
    <span className="visually-hidden" role="status">{standing && `${t('resultSheet.voiceBoard', { voice: standing.voice })} · ${rank}`}</span>
    {standing && <div className="practice-standing" ref={card} data-practice-standing>
      <div className="practice-standing-heading">
        <span><Trophy size={16} aria-hidden="true" /><span>{t('resultSheet.voiceBoard', { voice: standing.voice })}</span></span>
        <strong>{rank}</strong>
      </div>
      <ol className="practice-standing-rows" role="list">
        {standing.neighbors.map(({ row, place, tied }) => <li key={row.id} data-own={row.own || undefined}>
          <RankBadge place={place} tied={tied} />
          <span>{row.own ? t('resultSheet.you') : row.displayName}</span>
          {row.own && standing.personalBest && <small>{t('resultSheet.personalBest')}</small>}
          <strong>{formatScore(row.score)}</strong>
        </li>)}
      </ol>
    </div>}
  </>;
}
