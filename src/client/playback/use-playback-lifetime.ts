import { revokeOfflineMusicXml } from './offline-musicxml';
import { useEffect } from 'react';
import { clearPlaybackPreparation } from './playback-preparation';
import { attachmentFetch } from '../score-library/attachments/request';
import { attachmentPath } from '../score-library/attachments/api';
import { driveReadError, isSettingsReadDenied } from '../settings/settings-request';
import { holdUpdate } from '../updates/update-safety';
import { onDriveChange } from '../settings/navigation-events';
import { playbackStore, stopPlayback, type PlaybackSource } from './playback-store';

/** Audio authority and update protection; MusicXML owns its opening lifetime. */
export function usePlaybackLifetime(source: PlaybackSource) {
  useEffect(() => {
    const abort = new AbortController();
    const releaseUpdate = holdUpdate();
    const releaseDrive = onDriveChange(impact => {
      if (impact.driveId === source.choirId && impact.dropAuthority) stopPlayback();
    });
    const revoke = () => {
      if (abort.signal.aborted || playbackStore.getSnapshot() !== source) return;
      clearPlaybackPreparation(source); void revokeOfflineMusicXml(source).catch(() => undefined); stopPlayback();
    };
    const verify = async () => {
      try {
        const response = await attachmentFetch(attachmentPath(source.choirId, source.score.id, source.attachment.id), { signal: abort.signal });
        if (!response.ok) throw await driveReadError(response);
      } catch (reason) {
        if (isSettingsReadDenied(reason)) revoke();
        // Temporary failure does not revoke an already loaded source.
      }
    };
    const focus = () => { void verify(); };
    window.addEventListener('focus', focus);
    void verify();
    return () => { abort.abort(); releaseUpdate(); releaseDrive(); window.removeEventListener('focus', focus); };
  }, [source]);
}
