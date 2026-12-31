import { useLiveQuery } from 'dexie-react-hooks';
import { useMessages } from '../../i18n';
import { buildId } from '../../shared/build';
import type { ScoreSummary } from '../../shared/scores';
import type { useLibraryAttachments } from '../score-library/attachments/use-library-attachments';
import { requestWorker } from '../updates/worker-request';
import { hasOfflineVersion } from './offline-musicxml';
import { hasPlayback, playbackVersions } from './score-playback';

export function usePlaybackEntries(scores: ScoreSummary[], metadata: ReturnType<typeof useLibraryAttachments>,
  ownerKey: string | undefined, sessionId: string | null, experience = false) {
  const practice = useMessages('practice');
  const library = useMessages('library');
  const candidates = scores.flatMap(score => {
    const versions = playbackVersions(score, metadata.itemsFor(score.id));
    return versions.length ? [{ score, versions }] : [];
  });
  const key = JSON.stringify([ownerKey, sessionId, experience, candidates]);
  const result = useLiveQuery(async () => {
    const ready = new Set<string>();
    if (ownerKey && navigator.serviceWorker) {
      for (const { score, versions } of candidates) {
        if (await hasOfflineVersion({ score, choirId: score.choirId, ownerKey, sessionId, experience }, versions)) ready.add(score.id);
      }
      if (ready.size) {
        // Check the installed shell once, without triggering the player’s network repair.
        const worker = (await navigator.serviceWorker.ready).active;
        const reply = worker && await requestWorker(worker, { type: 'SAME_PAGE_CHECK_SHELL', buildId }, 20_000);
        if (!reply || typeof reply !== 'object' || !('available' in reply) || reply.available !== true) ready.clear();
      }
    }
    return { key, ready };
  }, [key]);

  return (score: ScoreSummary) => {
    const directory = metadata.statusFor(score.id) === 'ready' ? metadata.itemsFor(score.id) : undefined;
    const playable = hasPlayback(score, directory);
    const offline = result?.key === key && result.ready.has(score.id);
    const label = playable === false ? practice('playScoreEmpty') : library('playScore');
    const hint = offline ? practice('offlineReady') : playable ? library('offlineScoreControlOpenOnline') : label;
    return { label, hint, directory, playable, offline };
  };
}
