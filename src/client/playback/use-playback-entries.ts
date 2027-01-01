import { useLiveQuery } from 'dexie-react-hooks';
import { useMessages } from '../../i18n';
import { buildId } from '../../shared/build';
import type { ScoreSummary } from '../../shared/scores';
import type { useLibraryAttachments } from '../score-library/attachments/use-library-attachments';
import { requestWorker } from '../updates/worker-request';
import { useLayoutEffect, useSyncExternalStore } from 'react';
import type { ScoreAttachment } from '../../shared/attachments';
import { knownPlayback, rememberPlayback, playbackRevision, subscribePlaybackAvailability } from './verified-playback';
import { findOfflineVersion } from './offline-musicxml';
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
    const ready = new Map<string, ScoreAttachment>();
    if (ownerKey && navigator.serviceWorker) {
      for (const { score, versions } of candidates) {
        const version = await findOfflineVersion({ score, choirId: score.choirId, ownerKey, sessionId, experience }, versions);
        if (version) ready.set(score.id, version);
      }
      if (ready.size) {
        // Check the installed shell once, without triggering the player’s network repair.
        const worker = (await navigator.serviceWorker.ready).active;
        const reply = worker && await requestWorker(worker, { type: 'SAME_PAGE_CHECK_SHELL', buildId }, 20_000);
        if (!reply || typeof reply !== 'object' || !('available' in reply)) return null;
        if (reply.available !== true) ready.clear();
      }
    }
    return { key, ready, candidates };
  }, [key]);

  // A different row, sort order or remount must not turn an audited copy
  // into an online-only one while its directory and bytes are being read.
  useLayoutEffect(() => {
    if (!ownerKey || result?.key !== key) return;
    for (const { score } of result.candidates) {
      rememberPlayback({ score, choirId: score.choirId, ownerKey, sessionId, experience }, result.ready.get(score.id));
    }
  }, [key, result, ownerKey, sessionId, experience]);
  useSyncExternalStore(subscribePlaybackAvailability, playbackRevision);

  return (score: ScoreSummary) => {
    const directory = metadata.statusFor(score.id) === 'ready' ? metadata.itemsFor(score.id) : undefined;
    const playable = hasPlayback(score, directory);
    const offline = !!ownerKey && !metadata.denied && playable !== false &&
      (!!directory || metadata.restoring) && knownPlayback({ score, choirId: score.choirId, ownerKey, sessionId, experience },
        directory && playbackVersions(score, directory));
    const label = playable === false ? practice('playScoreEmpty') : library('playScore');
    const hint = offline ? practice('offlineReady') : playable ? library('offlineScoreControlOpenOnline') : label;
    return { label, hint, directory, playable, offline };
  };
}
