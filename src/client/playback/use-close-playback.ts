import { useLocation, useNavigate } from 'react-router-dom';
import { useAppNavigation } from '../navigation/navigation-context';
import { playbackStore, stopPlayback, type PlaybackSource } from './playback-store';

export function useClosePlayback(source: PlaybackSource | null | undefined) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const navigation = useAppNavigation();
  return () => {
    if (!source || playbackStore.getSnapshot() !== source) return;
    // Both library entries push the reader over the original library visit.
    if (source.fromLibrary && pathname === `/choirs/${source.choirId}/scores/${source.score.id}`) {
      // Keep practice active through the POP. Otherwise the uncovered PDF
      // can open its first-use guide and intercept the Back action.
      navigation.afterEditing(() => {
        if (playbackStore.getSnapshot() === source) void navigate(-1);
      });
    } else {
      stopPlayback();
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.reader-shell')?.focus({ preventScroll: true }));
    }
  };
}
