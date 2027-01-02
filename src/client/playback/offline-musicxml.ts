import { rememberPlayback } from './verified-playback';
import type { ScoreAttachment } from '../../shared/attachments';
import { musicXmlFiles } from '../platform/musicxml-files';
import { findActiveOfflineFile, localDatabase } from '../platform/local-database';
import { captureOfflineFileFence } from '../offline/preparation-tasks';
import { createLocalWorkspace, captureLocalWorkspaceSession, withLocalWorkspaceTransaction, type LocalWorkspaceOwnerKey } from '../platform/local-workspace';
import { attachmentDirectoryFence, attachmentWorkspace, readAttachmentDirectory, clearAttachmentDirectories } from '../score-library/attachments/attachment-directory';
import { readLogoutFence } from '../auth/logout-fence';
import { findVerifiedOfflineScore, rejectedOfflineCopy, sha256Hex } from '../offline/offline-score-verification';
import { captureNavigationIdentity } from '../settings/navigation-events';
import type { PlaybackSource } from './playback-store';
import { offlinePlayerAssetsReady, prepareOfflinePlayerAssets } from './offline-player-assets';

const keyFor = (source: PlaybackSource, owner: string) => JSON.stringify(['offline-musicxml', owner, source.choirId, source.score.id, source.attachment.id, source.attachment.revision]);
async function playbackWorkspace(source: PlaybackSource) {
  const base = await attachmentWorkspace(source.ownerKey.replace(/^experience:/, ''), source.choirId, source.score.id);
  if (!base) throw new Error('offline_identity_unavailable');
  return captureLocalWorkspaceSession(createLocalWorkspace((source.experience || source.ownerKey.startsWith('experience:') ? `experience:${base.ownerKey}` : base.ownerKey) as LocalWorkspaceOwnerKey, source.choirId, source.score.id));
}
/** Capture before authorization/download yields. Local files convey bytes, never authority. */
async function captureLocalMusicXml(source: PlaybackSource, signal: AbortSignal) {
  const current = captureNavigationIdentity();
  // Queue a single snapshot before the download. Cleanup queued behind it
  // must still invalidate this opening even if the foreground read times out.
  const { workspace, fence, directoryFence } = await localDatabase.transaction('r', localDatabase.system, async () => {
    const workspace = await playbackWorkspace(source);
    const [fence, directoryFence] = await Promise.all([captureOfflineFileFence(workspace), attachmentDirectoryFence(workspace)]);
    return { workspace, fence, directoryFence };
  });
  // captureOfflineFileFence also verifies active owner and captured workspace
  // session epoch inside its read transaction; it is part of every current guard.
  const assertCurrent = async () => {
    signal.throwIfAborted();
    // Read one consistent snapshot without queuing three transactions behind
    // other IndexedDB work during the bounded post-download check.
    const [logout, directory, files] = await localDatabase.transaction('r', localDatabase.system, async () =>
      Promise.all([readLogoutFence(), attachmentDirectoryFence(workspace), captureOfflineFileFence(workspace)]),
    );
    if (!current() || directoryFence !== directory || fence !== files ||
        (logout && workspace.ownerKey.replace(/^experience:/, '') === `user:${logout.userId}`)) {
      throw new Error('offline_identity_changed');
    }
    signal.throwIfAborted();
  };
  await assertCurrent();
  return {
    workspace,
    cacheIdentity: JSON.stringify([workspace.sessionEpoch, directoryFence, fence]),
    assertCurrent,
    async read() {
      await assertCurrent();
      const record = await withLocalWorkspaceTransaction(workspace, 'r', [], () => localDatabase.system.get(keyFor(source, workspace.ownerKey)));
      if (!record?.blob || record.blob.size !== source.attachment.sizeBytes) return null;
      const bytes = await record.blob.arrayBuffer();
      try { if (await sha256Hex(bytes) !== JSON.parse(record.value).sha256) return null; }
      catch { return null; }
      await assertCurrent();
      return new Uint8Array(bytes);
    },
    async save(bytes: Uint8Array, taskSignal?: AbortSignal, prepareScore = false) {
      taskSignal?.throwIfAborted();
      if (bytes.byteLength !== source.attachment.sizeBytes) throw new Error('musicxml_size_mismatch');
      const blob = new Blob([bytes.slice().buffer]);
      const sha256 = await sha256Hex(await blob.arrayBuffer());
      await withLocalWorkspaceTransaction(workspace, 'rw', [], async () => {
        await assertCurrent();
        taskSignal?.throwIfAborted();
        const key = keyFor(source, workspace.ownerKey);
        const files = musicXmlFiles({ ...workspace, attachmentId: source.attachment.id });
        // A completed opening can finish saving after a later one.
        const keys = await files.primaryKeys();
        if (keys.some(id => JSON.parse(id).at(-1) > source.attachment.revision)) throw new Error('musicxml_superseded');
        const existing = await localDatabase.system.get(key);
        let pdfMap;
        if (existing) {
          try {
            const saved = JSON.parse(existing.value);
            if (saved.sha256 === sha256) pdfMap = saved.pdfMap;
          } catch { /* A valid download repairs invalid local metadata. */ }
        }
        await localDatabase.system.put({ key, value: JSON.stringify({ sha256, scoreName: source.score.fileName, pdfMap }), blob });
        await localDatabase.system.bulkDelete(keys.filter(id => id !== key));
        await assertCurrent(); // Roll back if cancellation/navigation arrived during the writes.
        taskSignal?.throwIfAborted();
      });
      if (!prepareScore) return;
      // Practice can become playable before the reader finishes saving the
      // PDF and its authorization snapshot. Join that same score task with
      // the original cleanup fence and an opening that survives navigation.
      const file = await findActiveOfflineFile(workspace.ownerKey, workspace.choirId, workspace.scoreId);
      if (file?.versionId === source.score.currentVersion.id && file.sha256 === source.score.currentVersion.sha256) return;
      const { OfflinePreparation } = await import('../offline/offline-score');
      await assertCurrent();
      taskSignal?.throwIfAborted();
      const owner = workspace.ownerKey.replace(/^experience:/, '');
      const userId = owner.startsWith('user:') ? owner.slice(5) : null;
      const preparation = new OfflinePreparation(workspace, source.score, userId, Promise.resolve(fence));
      try { await preparation.prepare('opened'); }
      finally { preparation.dispose(); }
    },
  };
}
export async function captureMusicXmlAccess(source: PlaybackSource, signal: AbortSignal) {
  const { cacheIdentity, assertCurrent, read, save } = await captureLocalMusicXml(source, signal);
  return { cacheIdentity, assertCurrent, read, save };
}
// Private: capture all protected-content eligibility and its read lifetime. The
// caller separately establishes current public-bundle validity for this task.
async function captureOfflineMusicXmlRead(source: PlaybackSource, signal: AbortSignal, purpose: 'open' | 'indicator' = 'open') {
  const { workspace, read } = await captureLocalMusicXml(source, signal);
  const directory = await readAttachmentDirectory(workspace, source.score, source.score.attachmentCount === undefined);
  if (!directory?.some(item => item.id === source.attachment.id && item.scoreId === source.score.id && item.revision === source.attachment.revision && item.sizeBytes === source.attachment.sizeBytes && item.kind === 'musicxml' && !item.trashExpiresAt)) return null;
  // The list only needs a display hint. Opening and preparing music always
  // require a full PDF and annotation check before returning a byte reader.
  const pdf = purpose === 'open' ? await findVerifiedOfflineScore(workspace)
    : await findActiveOfflineFile(workspace.ownerKey, workspace.choirId, workspace.scoreId);
  if (pdf?.versionId !== source.score.currentVersion.id || pdf.sha256 !== source.score.currentVersion.sha256) return null;
  if (purpose === 'indicator') {
    if (!pdf.verifiedAt || pdf.scopeKey !== workspace.scopeKey || rejectedOfflineCopy(pdf) ||
        pdf.blob?.size !== source.score.currentVersion.sizeBytes) return null;
    const keys = await localDatabase.offlineSnapshots.where('scopeKey').equals(workspace.scopeKey).primaryKeys();
    if (!keys.includes(pdf.key)) return null;
  }
  return read;
}
export async function readOfflineMusicXml(source: PlaybackSource, signal: AbortSignal = new AbortController().signal) {
  const read = await captureOfflineMusicXmlRead(source, signal);
  // Independent reads always audit the currently stored public bundle.
  if (!read || !await offlinePlayerAssetsReady()) return null;
  const bytes = await read();
  if (bytes) rememberPlayback(source, source.attachment);
  return bytes;
}
// A newer version retires only the selected revision. Other files and
// versions in this drive remain authorized.
export async function discardPlaybackVersion(source: PlaybackSource) {
  const current = captureNavigationIdentity();
  const workspace = await playbackWorkspace(source);
  await withLocalWorkspaceTransaction(workspace, 'rw', [], async () => {
    if (!current()) return;
    await localDatabase.system.delete(keyFor(source, workspace.ownerKey));
    rememberPlayback(source);
  });
}
export async function revokeOfflineMusicXml(source: PlaybackSource) {
  const current = captureNavigationIdentity();
  const workspace = await playbackWorkspace(source);
  await withLocalWorkspaceTransaction(workspace, 'rw', [], async () => {
    if (!current()) return;
    await clearAttachmentDirectories(workspace);
    await musicXmlFiles({ ...workspace, attachmentId: source.attachment.id }).delete();
  });
}

export async function prepareOfflineMusicXml(source: PlaybackSource, save: () => Promise<void>, signal?: AbortSignal) {
  // Raw originals also accelerate online opens when the full offline bundle
  // is unavailable. Saving them must not depend on public asset preparation.
  signal?.throwIfAborted();
  await save();
  signal?.throwIfAborted();
  await prepareOfflinePlayerAssets(signal);
  // Only this preparation may reuse the public audit it has just awaited. The
  // private read still checks directory/PDF authority, raw SHA and all fences.
  const read = await captureOfflineMusicXmlRead(source, signal ?? new AbortController().signal);
  if (!read || !await read()) throw new Error('offline_musicxml_incomplete');
  rememberPlayback(source, source.attachment);
}

// Optional geometry lives with the already-authorized XML, so access revocation,
// replacement and logout remove both. Never create an offline file here.
export async function pdfMapCache(source: PlaybackSource, digest: string, signal: AbortSignal, boxes?: unknown) {
  const { workspace, assertCurrent } = await captureLocalMusicXml(source, signal);
  const key = keyFor(source, workspace.ownerKey);
  await assertCurrent();
  return withLocalWorkspaceTransaction(workspace, boxes ? 'rw' : 'r', [], async () => {
    const record = await localDatabase.system.get(key);
    if (!record?.blob) return;
    const meta = JSON.parse(record.value);
    if (meta.sha256 !== digest) return;
    const pdf = source.score.currentVersion;
    const identity = JSON.stringify([1, pdf.id, pdf.sha256, source.attachment.sourcePdfVersionId]);
    if (boxes) {
      await assertCurrent();
      await localDatabase.system.update(key, { value: JSON.stringify({ ...meta, pdfMap: { identity, boxes } }) });
    }
    await assertCurrent();
    return meta.pdfMap?.identity === identity ? meta.pdfMap.boxes as unknown : undefined;
  });
}

// Skip PDF verification for absent originals. The list checks the public shell once.
export async function findOfflineVersion(source: Omit<PlaybackSource, 'attachment'>, versions: ScoreAttachment[]) {
  const signal = new AbortController().signal;
  for (const attachment of versions) {
    const candidate = { ...source, attachment };
    try {
      const workspace = await playbackWorkspace(candidate);
      if (!await localDatabase.system.get(keyFor(candidate, workspace.ownerKey))) continue;
      const read = await captureOfflineMusicXmlRead(candidate, signal, 'indicator');
      if (read && await read()) return attachment;
    } catch { /* A missing or damaged copy does not rule out other versions. */ }
  }
  return undefined;
}
