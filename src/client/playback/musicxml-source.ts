import type { PreparedMusicXmlDocument } from '@same-page/player/musicxml-direction-timing';
import { PracticeOpeningError } from "./practice-error";
import { readAttachment, attachmentFileUrl } from '../score-library/attachments/api';
import { attachmentRead } from '../score-library/attachments/request';
import { networkFailure, readBody } from '../../shared/read-transport';
import { untilAborted } from '../platform/abortable';
import { captureNavigationIdentity } from '../settings/navigation-events';
import { driveReadError, DriveReadUnavailableError, isSettingsReadDenied, SettingsRequestError } from '../settings/settings-request';
import { captureMusicXmlAccess, readOfflineMusicXml, revokeOfflineMusicXml } from './offline-musicxml';
import type { acquirePlaybackPreparation } from './playback-preparation';
import type { PlaybackSource } from './playback-store';

export const MUSICXML_READ_TIMEOUT_MS = 180_000;
export type MusicXmlReadProgress = { phase: 'access' | 'local' | 'download'; loaded?: number; total?: number };

type Metadata = Awaited<ReturnType<typeof readAttachment>>;
type PendingMetadata = { controller: AbortController; promise: Promise<Metadata>; consumers: number; settled: boolean };
// Exact source identity is one explicit opening, including its owner/effective session.
// Settled values are never retained as authority for a later opening or focus.
const metadata = new WeakMap<PlaybackSource, PendingMetadata>();
export function readPlaybackAttachment(source: PlaybackSource, signal: AbortSignal) {
  signal.throwIfAborted();
  let pending = metadata.get(source);
  if (!pending) {
    const controller = new AbortController();
    pending = { controller, consumers: 0, settled: false, promise: readAttachment(source.choirId, source.score.id, source.attachment.id, controller.signal) };
    metadata.set(source, pending);
    const task = pending;
    // A lifetime-hook consumer must not keep a timed-out opening alive and make
    // a retry join that same hung request forever. This bounds the shared task.
    const timeout = setTimeout(() => controller.abort(new PracticeOpeningError("attachmentTimeout")), MUSICXML_READ_TIMEOUT_MS);
    const forget = () => { clearTimeout(timeout); if (metadata.get(source) === task) metadata.delete(source); };
    controller.signal.addEventListener('abort', forget, { once: true });
    const settled = () => { task.settled = true; controller.signal.removeEventListener('abort', forget); forget(); };
    void task.promise.then(settled, settled);
  }
  const task = pending;
  task.consumers++;
  return new Promise<Metadata>((resolve, reject) => {
    let finished = false;
    const finish = (action: () => void) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', aborted);
      task.controller.signal.removeEventListener('abort', taskAborted);
      task.consumers--;
      if (!task.settled && !task.consumers) {
        if (metadata.get(source) === task) metadata.delete(source);
        task.controller.abort();
      }
      action();
    };
    const aborted = () => finish(() => reject(signal.reason));
    const taskAborted = () => finish(() => reject(task.controller.signal.reason));
    task.controller.signal.addEventListener('abort', taskAborted, { once: true });
    signal.addEventListener('abort', aborted, { once: true });
    void task.promise.then(value => finish(() => resolve(value)), reason => finish(() => reject(reason)));
  });
}
const temporary = (reason: unknown) => networkFailure(reason) || reason instanceof SettingsRequestError && reason.status >= 500 ||
  reason instanceof DriveReadUnavailableError;
const identityChanged = (reason: unknown) => reason instanceof Error && ['offline_identity_changed', 'local_workspace_owner_changed'].includes(reason.message);
// An initial guardrail, to be tuned with device Blob+SHA measurements. A stalled
// local store must not keep a working network request behind an unbounded read.
const LOCAL_READ_BUDGET_MS = 250;
// Explicit offline preparation has no network fallback for local checks.
// Allow storage contention without leaving a stalled check pending forever.
const SAVE_CHECK_BUDGET_MS = 15_000;
type MusicXmlAccess = Awaited<ReturnType<typeof captureMusicXmlAccess>>;
const localStorageTimeout = new Error('musicxml_local_storage_timeout');

async function withLocalReadBudget<T>(signal: AbortSignal, localAbort: AbortController, budgetMs: number, read: (signal: AbortSignal) => Promise<T>) {
  const attempt = AbortSignal.any([signal, localAbort.signal]);
  attempt.throwIfAborted();
  let onAbort!: () => void;
  const interrupted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(attempt.reason);
    attempt.addEventListener('abort', onAbort, { once: true });
  });
  const timer = setTimeout(() => localAbort.abort(localStorageTimeout), budgetMs);
  try {
    return await Promise.race([interrupted, read(attempt)]);
  } finally {
    clearTimeout(timer);
    attempt.removeEventListener('abort', onAbort);
  }
}

async function boundedLocalPreparation(accessRead: Promise<{ access: MusicXmlAccess } | { reason: unknown }>, preparation: ReturnType<typeof acquirePlaybackPreparation>, signal: AbortSignal, localAbort: AbortController) {
  try {
    return await withLocalReadBudget(signal, localAbort, LOCAL_READ_BUDGET_MS, async attempt => {
      const captured = await accessRead;
      attempt.throwIfAborted();
      if ('reason' in captured) {
        if (identityChanged(captured.reason)) throw captured.reason;
        return null;
      }
      const access = captured.access;
      await access.assertCurrent();
      attempt.throwIfAborted();
      const cached = preparation.read(access.cacheIdentity);
      if (cached) return { access, cached, bytes: cached.bytes };
      let bytes: Uint8Array<ArrayBuffer> | null;
      try { bytes = await access.read(); }
      catch (reason) { if (identityChanged(reason)) throw reason; bytes = null; }
      attempt.throwIfAborted();
      await access.assertCurrent();
      attempt.throwIfAborted();
      return { access, cached: undefined, bytes };
    });
  } catch (reason) {
    signal.throwIfAborted();
    if (reason === localStorageTimeout) return null;
    throw reason;
  }
}

async function verifyFinalAccess(access: MusicXmlAccess, signal: AbortSignal) {
  try {
    await untilAborted(access.assertCurrent(), signal);
    signal.throwIfAborted();
  } catch (reason) {
    signal.throwIfAborted();
    if (identityChanged(reason)) throw reason;
    // A failed workspace guard cannot authorize an offline fallback or bypass
    // a previously captured identity fence.
    throw new PracticeOpeningError("localVerificationInterrupted", { cause: reason });
  }
}

export function validateMusicXmlAttachment(source: PlaybackSource, fresh: Metadata) {
  const selected = source.attachment;
  if (fresh.id !== selected.id || fresh.scoreId !== source.score.id || fresh.kind !== 'musicxml' || fresh.trashExpiresAt !== null) {
    throw new PracticeOpeningError("attachmentRevisionMissing");
  }
  if (fresh.revision > selected.revision) throw new PracticeOpeningError("attachmentUpdated");
  if (fresh.revision !== selected.revision || fresh.sizeBytes !== selected.sizeBytes) throw new PracticeOpeningError("attachmentRevisionMissing");
}
function responseRevision(response: Response) {
  const revision = response.headers.get('X-Attachment-Revision');
  if (!revision || !/^[1-9]\d*$/.test(revision)) return undefined;
  const number = Number(revision);
  return Number.isSafeInteger(number) ? number : undefined;
}
function lazyOriginalSave(source: PlaybackSource, openingSignal: AbortSignal, current: () => boolean) {
  return async (bytes: Uint8Array, taskSignal?: AbortSignal) => {
    const localAbort = new AbortController();
    const signal = taskSignal ? AbortSignal.any([openingSignal, taskSignal]) : openingSignal;
    try {
      signal.throwIfAborted();
      if (!current()) throw new Error('offline_identity_changed');
      // Capture the new explicit save's fences before fresh server authorization.
      const access = await withLocalReadBudget(signal, localAbort, SAVE_CHECK_BUDGET_MS, async attempt => {
        const access = await captureMusicXmlAccess(source, attempt);
        await access.assertCurrent();
        attempt.throwIfAborted();
        return access;
      });
      signal.throwIfAborted();
      if (!current()) throw new Error('offline_identity_changed');
      validateMusicXmlAttachment(source, await readPlaybackAttachment(source, signal));
      await withLocalReadBudget(signal, localAbort, SAVE_CHECK_BUDGET_MS, attempt => verifyFinalAccess(access, attempt));
      signal.throwIfAborted();
      if (!current()) throw new Error('offline_identity_changed');
      await access.save(bytes, signal, true);
    } catch (reason) {
      if (!openingSignal.aborted && current() && isSettingsReadDenied(reason)) await revokeOfflineMusicXml(source).catch(() => undefined);
      throw reason;
    } finally {
      localAbort.abort();
    }
  };
}
function readOriginal(response: Response, total: number, signal: AbortSignal, report: (progress: MusicXmlReadProgress) => void) {
  let lastPercent = 0;
  return readBody(response, signal, undefined, loaded => {
    if (loaded > total) throw new Error('musicxml_size_mismatch');
    const percent = Math.floor(loaded / total * 100);
    if (percent !== lastPercent) { report({ phase: 'download', loaded, total }); lastPercent = percent; }
  });
}

export async function resolveMusicXmlSource(
  source: PlaybackSource, signal: AbortSignal, preparation: ReturnType<typeof acquirePlaybackPreparation>,
  { onAuthorized, onProgress, onInvalidated }: {
    onAuthorized?(): void;
    onProgress?(progress: MusicXmlReadProgress): void;
    onInvalidated?(reason: unknown): void;
  } = {},
) {
  const report = (progress: MusicXmlReadProgress) => {
    if (signal.aborted) return;
    try { onProgress?.(progress); } catch { /* Display observers cannot block opening. */ }
  };
  report({ phase: 'access' });
  const current = captureNavigationIdentity();
  // Start before local workspace I/O, allowing the lifetime hook to join this
  // opening's in-flight metadata without keeping a successful auth TTL.
  const freshRead = navigator.onLine ? readPlaybackAttachment(source, signal) : Promise.reject<Metadata>(new TypeError('offline'));
  const localAbort = new AbortController();
  // Online-only preparations still require fresh metadata. An independently
  // verified offline copy can open while that same request is pending.
  const accessRead = captureMusicXmlAccess(source, signal);
  const accessResult = accessRead.then(access => ({ access }), reason => ({ reason }));
  const assertNavigation = () => {
    signal.throwIfAborted();
    if (!current()) throw new Error('offline_identity_changed');
  };
  let offline: ReturnType<typeof readOfflineMusicXml> | undefined;
  const localCopy = () => offline ??= readOfflineMusicXml(source, signal);
  const fromOffline = (bytes: Uint8Array) => ({ bytes, prepared: undefined, tier: 'offline' as const, deferredSave: undefined, save: null, retainPreparation: undefined });
  const recoverOffline = async (reason: unknown) => {
    if (!temporary(reason)) throw reason;
    const bytes = await localCopy();
    assertNavigation();
    if (!bytes) {
      if (reason instanceof DriveReadUnavailableError) throw reason;
      const timedOut = reason instanceof DOMException && reason.name === 'TimeoutError';
      throw new PracticeOpeningError(timedOut ? "attachmentTimeout" : "offlineNotReady", { cause: reason });
    }
    return fromOffline(bytes);
  };
  const readFailed = async (reason: unknown) => {
    signal.throwIfAborted();
    if (!current()) throw new Error('offline_identity_changed', { cause: reason });
    if (isSettingsReadDenied(reason)) {
      await revokeOfflineMusicXml(source).catch(() => undefined);
      throw reason;
    }
    return recoverOffline(reason);
  };
  let fresh: Metadata;
  try {
    if (onInvalidated && navigator.onLine) {
      // Avoid a second disk audit if metadata already arrived during capture.
      let pending = true;
      const local = accessResult.then(async captured => {
        if (!pending || signal.aborted || 'reason' in captured) return null;
        return localCopy().catch(() => null);
      });
      const first = await Promise.race([freshRead, local]).finally(() => { pending = false; });
      if (first instanceof Uint8Array) {
        assertNavigation();
        void freshRead.then(value => validateMusicXmlAttachment(source, value)).catch(reason => {
          if (signal.aborted || !current()) return;
          if (isSettingsReadDenied(reason) || reason instanceof PracticeOpeningError &&
              (reason.code === 'attachmentUpdated' || reason.code === 'attachmentRevisionMissing')) onInvalidated(reason);
        });
        return fromOffline(first);
      }
      fresh = first ?? await freshRead;
    } else fresh = await freshRead;
  } catch (reason) {
    localAbort.abort();
    return readFailed(reason);
  }
  assertNavigation();
  try { validateMusicXmlAttachment(source, fresh); }
  catch (reason) { localAbort.abort(); throw reason; }
  onAuthorized?.();
  report({ phase: 'local' });
  const local = await boundedLocalPreparation(accessResult, preparation, signal, localAbort);
  assertNavigation();
  const access = local?.access;
  // The fast read budget only decides when playback can use the network.
  // A slow initial capture can still save after readiness, but must never
  // acquire replacement fences or accept a late cache hit.
  const deferredSave = !access && localAbort.signal.reason === localStorageTimeout
    ? async (bytes: Uint8Array, taskSignal: AbortSignal) => {
      const captured = await withLocalReadBudget(taskSignal, new AbortController(), SAVE_CHECK_BUDGET_MS, async attempt => {
        const result = await accessResult;
        attempt.throwIfAborted();
        if ('reason' in result) throw result.reason;
        await verifyFinalAccess(result.access, attempt);
        return result.access;
      });
      assertNavigation();
      await captured.save(bytes, taskSignal, true);
    } : undefined;
  const result = (bytes: Uint8Array, tier: 'prepared' | 'local' | 'network', prepared?: PreparedMusicXmlDocument) => ({
    bytes,
    prepared,
    tier,
    deferredSave,
    save: access?.save ?? lazyOriginalSave(source, signal, current),
    retainPreparation: access && ((prepared: PreparedMusicXmlDocument) => {
      if (signal.aborted) return;
      void access.assertCurrent().then(() => {
        if (!signal.aborted) preparation.save(access.cacheIdentity, bytes, prepared);
      }).catch(() => undefined);
    }),
  });
  if (local?.cached) return result(local.cached.bytes, 'prepared', local.cached.prepared);
  if (local?.bytes) return result(local.bytes, 'local');
  try {
    const url = attachmentFileUrl(source.choirId, fresh);
    report({ phase: 'download', loaded: 0, total: fresh.sizeBytes });
    const { response, body: bytes } = await attachmentRead(`${url}${url.includes('?') ? '&' : '?'}revision=${fresh.revision}`, { signal }, (response, attempt) => {
      // A successful version-pinned response must identify the exact requested version.
      if (responseRevision(response) !== fresh.revision) throw new PracticeOpeningError("attachmentRevisionMissing");
      return readOriginal(response, fresh.sizeBytes, attempt, report);
    });
    signal.throwIfAborted();
    if (!response.ok) {
      const revision = response.status === 409 ? responseRevision(response) : undefined;
      if (revision !== undefined) throw new PracticeOpeningError(revision > fresh.revision ? "attachmentUpdated" : "attachmentRevisionMissing");
      throw await driveReadError(response);
    }
    if (!bytes || bytes.byteLength !== fresh.sizeBytes) throw new Error('musicxml_size_mismatch');
    // Cache lookup is optional. A captured identity fence is mandatory, so
    // let the opening's deadline and cancellation govern its transaction.
    if (access) await verifyFinalAccess(access, signal);
    assertNavigation();
    return result(bytes, 'network');
  } catch (reason) {
    return readFailed(reason);
  }
}
