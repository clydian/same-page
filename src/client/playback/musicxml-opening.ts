import { PlayerModuleLoadError, PracticeOpeningError, type PracticeOpeningErrorCode } from "./practice-error";
import type { PlayerSession } from '@same-page/player';
import { acquirePlaybackPreparation, clearPlaybackPreparation } from './playback-preparation';
import { resolveMusicXmlSource, validateMusicXmlAttachment, MUSICXML_READ_TIMEOUT_MS, type MusicXmlReadProgress } from './musicxml-source';
import { musicXmlLoadingTracker } from './musicxml-loading';
import { bindPdfPlayback } from "./pdf-playback";
import { playbackStore, stopPlayback, type PlaybackSource } from './playback-store';
import { readAttachment } from '../score-library/attachments/api';
import { isSettingsReadDenied } from '../settings/settings-request';
import { holdUpdate } from '../updates/update-safety';
import { captureNavigationIdentity, onDriveChange } from '../settings/navigation-events';
import { prepareOfflineMusicXml, revokeOfflineMusicXml, discardPlaybackVersion } from './offline-musicxml';

// This module is lazy. Keep the public engine result for this document just
// like the player shell, including failures until the recovery page reloads.
const engineModule = import('@same-page/player').catch(cause => new PlayerModuleLoadError('player_module_load_failed', { cause }));

export interface MusicXmlOpeningSnapshot {
  session: PlayerSession | null;
  progress: MusicXmlReadProgress;
  error: string | null;
  errorCode?: PracticeOpeningErrorCode;
  moduleError?: PlayerModuleLoadError;
  offlineStatus: 'preparing' | 'ready' | 'failed';
}
interface OpeningTarget { source: PlaybackSource; container: HTMLDivElement; viewport: HTMLDivElement }

/** One explicit practice opening owns every retry and its protected results. */
export function openMusicXmlPlayback({ source, container, viewport }: OpeningTarget, changed: (snapshot: MusicXmlOpeningSnapshot) => void) {
  let disposed = false;
  let stopAttempt: ((allowSave?: boolean) => void) | undefined;
  let snapshot: MusicXmlOpeningSnapshot;
  let verifyAuthority = () => {};
  let retryOffline = () => {};
  const releaseUpdate = holdUpdate();
  const releaseDrive = onDriveChange(impact => {
    if (impact.driveId === source.choirId && impact.dropAuthority && playbackStore.getSnapshot() === source) {
      dispose(false); stopPlayback();
    }
  });
  const focus = () => verifyAuthority();
  const pauseForAudio = (event: Event) => {
    if (event.target instanceof HTMLMediaElement) snapshot.session?.pause();
  };
  window.addEventListener('focus', focus);
  document.addEventListener('play', pauseForAudio, true);
  const revoke = (removeCopy = true) => {
    if (disposed || playbackStore.getSnapshot() !== source) return;
    clearPlaybackPreparation(source);
    void (removeCopy ? revokeOfflineMusicXml(source) : discardPlaybackVersion(source)).catch(() => undefined);
    dispose(false); stopPlayback();
  };
  const publish = (patch: Partial<MusicXmlOpeningSnapshot>) => {
    if (disposed) return;
    snapshot = { ...snapshot, ...patch };
    changed(snapshot);
  };
  const retry = () => {
    if (disposed) return;
    stopAttempt?.();
    retryOffline = () => {};
    snapshot = { session: null, progress: { phase: 'access' }, error: null, offlineStatus: 'preparing' };
    publish({});
    const abort = new AbortController();
    const authorityAbort = new AbortController();
    const lease = acquirePlaybackPreparation(source);
    const loading = musicXmlLoadingTracker();
    let active = true;
    let player: PlayerSession | undefined;
    let unsubscribe: (() => void) | undefined;
    let stopOffline = () => {};
    let savingOriginal = false;
    let automaticStarted = false;
    const timeout = setTimeout(() => {
      const reason = new PracticeOpeningError("attachmentTimeout");
      abort.abort(reason);
      loading.end('error');
      publish({ error: reason.message, errorCode: reason.code });
    }, MUSICXML_READ_TIMEOUT_MS);
    verifyAuthority = () => {
      // Focus is a fresh authority check, never a cached opening permission.
      void readAttachment(source.choirId, source.score.id, source.attachment.id, authorityAbort.signal)
        .then(fresh => validateMusicXmlAttachment(source, fresh)).catch(reason => {
          if (!active || authorityAbort.signal.aborted) return;
          if (isSettingsReadDenied(reason)) revoke();
          else if (reason instanceof PracticeOpeningError) revoke(false);
        });
    };
    stopAttempt = allowSave => {
      active = false; authorityAbort.abort(); clearTimeout(timeout);
      // Once playable, the authorized original belongs to the local workspace.
      // Keep its captured fences through commit, even on an immediate return.
      if (!allowSave || !savingOriginal) { abort.abort(); stopOffline(); }
      unsubscribe?.(); player?.dispose(); lease.release(); loading.end('cancelled');
    };
    void (async () => {
      // The public engine needs no score data. Keep authorization and source
      // validation inside the resolver, and join before starting a session.
      const current = captureNavigationIdentity();
      const [resolved, engine] = await Promise.all([
        resolveMusicXmlSource(source, abort.signal, lease, {
          onAuthorized: () => loading.stage('authorized'),
          onProgress: progress => { if (active && !abort.signal.aborted) publish({ progress }); },
          onInvalidated: reason => revoke(isSettingsReadDenied(reason)),
        }),
        // A missing module must not mask a simultaneous access denial.
        engineModule,
      ]);
      if (!current()) throw new Error('offline_identity_changed');
      abort.signal.throwIfAborted();
      if (!active) return;
      clearTimeout(timeout);
      if (engine instanceof PlayerModuleLoadError) {
        loading.end('error');
        publish({ moduleError: engine });
        return;
      }
      loading.source(resolved.tier); loading.stage('raw-ready');
      const automaticSave = resolved.deferredSave ?? (resolved.retainPreparation ? resolved.save : null);
      publish({ offlineStatus: resolved.tier === 'offline' ? 'ready' : automaticSave ? 'preparing' : 'failed' });
      if (resolved.tier === 'offline') loading.stage('offline-ready');
      else if (resolved.deferredSave) loading.stage('offline-save-deferred');
      else if (!automaticSave) loading.stage('offline-retry-required');
      const prepareOffline = (automatic = false) => {
        const save = automatic ? automaticSave : resolved.save;
        if (!active || abort.signal.aborted || !save) return;
        stopOffline();
        const task = new AbortController();
        const signal = AbortSignal.any([abort.signal, task.signal]);
        stopOffline = () => task.abort();
        publish({ offlineStatus: 'preparing' });
        savingOriginal = automatic;
        void prepareOfflineMusicXml(source, async () => {
          try { await save(resolved.bytes, signal, true); }
          finally { savingOriginal = false; }
        }, signal).then(() => {
          if (!active || signal.aborted) return;
          publish({ offlineStatus: 'ready' }); loading.stage('offline-ready');
        }).catch(reason => {
          if (!active || signal.aborted) return;
          if (isSettingsReadDenied(reason)) { revoke(); return; }
          publish({ offlineStatus: 'failed' });
        });
      };
      retryOffline = () => {
        // Only a user action may use the resolver's fresh write-intent path.
        automaticStarted = true;
        prepareOffline();
      };
      const frontReady = () => {
        if (!active || abort.signal.aborted) return;
        const status = player?.getSnapshot().status;
        if (status === 'error') { loading.end('error'); stopOffline(); }
        else if (status === 'ready' && !automaticStarted && automaticSave) {
          automaticStarted = true; prepareOffline(true);
        }
      };
      player = engine.createPlayerSession(container, resolved.bytes, {
        scrollElement: viewport, prepared: resolved.prepared,
        onLoadingStage: stage => { if (active) loading.stage(stage); },
        onPrepared: resolved.retainPreparation,
      });
      const unbind = bindPdfPlayback({ source, session: player, bytes: resolved.bytes });
      const stop = player.subscribe(frontReady);
      unsubscribe = () => { unbind(); stop(); };
      publish({ session: player });
      frontReady();
    })().catch(reason => {
      clearTimeout(timeout);
      if (!active || abort.signal.aborted) return;
      loading.end('error');
      if (isSettingsReadDenied(reason)) { revoke(); return; }
      if (reason instanceof PracticeOpeningError && reason.code === 'attachmentUpdated') {
        clearPlaybackPreparation(source);
        void discardPlaybackVersion(source).catch(() => undefined);
      }
      const error = reason instanceof PracticeOpeningError ? reason : new PracticeOpeningError("readFailure");
      publish({ error: reason instanceof Error ? reason.message : error.message, errorCode: error.code });
    });
  };
  const dispose = (allowSave = true) => {
    if (disposed) return;
    disposed = true;
    stopAttempt?.(allowSave);
    releaseUpdate(); releaseDrive(); releasePlayback();
    window.removeEventListener('focus', focus);
    document.removeEventListener('play', pauseForAudio, true);
  };
  const releasePlayback = playbackStore.subscribe(() => {
    if (playbackStore.getSnapshot() !== source) dispose();
  });
  retry();
  return { retry, retryOffline: () => { if (!disposed) retryOffline(); }, dispose };
}
