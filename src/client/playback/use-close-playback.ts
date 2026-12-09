import { useLocation, useNavigate } from 'react-router-dom';
import { playbackStore, stopPlayback, type PlaybackSource } from './playback-store';

export function useClosePlayback(source: PlaybackSource | null | undefined) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  return () => {
    if (!source || playbackStore.getSnapshot() !== source) return;
    stopPlayback();
    // Both library entries push the reader over the original library visit.
    if (source.fromLibrary && pathname === `/choirs/${source.choirId}/scores/${source.score.id}`) {
      void navigate(-1);
    } else {
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.reader-shell')?.focus({ preventScroll: true }));
    }
  };
}
