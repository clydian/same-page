import { useMessages } from '../../i18n';

export function RankBadge({ place, tied }: { place: number; tied: boolean }) {
  const t = useMessages('practice');
  return <span className="challenge-rank" data-place={place}>
    <span aria-hidden="true">{place}</span>
    <span className="visually-hidden">{t(tied ? 'sight.rankTied' : 'sight.rankPlace', { place })}</span>
  </span>;
}
