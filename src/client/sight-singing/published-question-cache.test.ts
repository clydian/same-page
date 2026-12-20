import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { pieceGroups, type PublishedQuestion } from '../../shared/sight-singing';
import { beginLogout } from '../auth/logout-fence';
import { storeOfflineSession } from '../auth/offline-session';
import { clearLocalFiles } from '../offline/local-files';
import { localDatabase } from '../platform/local-database';
import { activateAuthenticatedLocalOwner, createLocalWorkspace } from '../platform/local-workspace';
import { publishedQuestionFiles, publishedQuestionStorageId } from '../platform/published-question-files';
import { rememberDriveAccessRevoked, rememberLocalDriveDirectory } from '../score-library/local-drive-directory';
import { capturePublishedCatalog, capturePublishedQuestionCopy, forgetPublishedQuestionAccess, readPublishedQuestionCopies, recordPublishedQuestionChange } from './published-question-cache';

const scope = { userId: 'singer', sessionId: 'session', choirId: 'drive' };
const score: PublishedQuestion = { id: 'd6cd0fb9-ea47-48fe-8ef3-86ac8993b1c3', title: 'Synthesized', first: 0, last: 0,
  version: 1, scoreId: null, attachmentId: null, revision: null, canEdit: true, publisher: { kind: 'official' },
  snapshot: { name: 'question.musicxml', editToken: '2938659c-728e-4819-b2ce-adf1e9444860' } };
const rhythm = { ...score, id: '2b79e80e-99d7-4744-92a1-252011ee3c2c', exerciseType: 'rhythm' } as const;
const signal = () => new AbortController().signal;
const bytes = new Uint8Array([60, 65, 62]);
const expiresAt = () => Date.now() + 60_000;

async function setupDrive() {
  const owner = await activateAuthenticatedLocalOwner(scope.userId);
  const workspace = createLocalWorkspace(owner, scope.choirId, '');
  await rememberLocalDriveDirectory(workspace, { id: scope.choirId, name: 'Synthetic drive', guestAdmissionMode: 'invite' }, [], signal(), true);
  return workspace;
}

beforeEach(async () => {
  vi.stubGlobal('Blob', NodeBlob);
  await localDatabase.open();
  await localDatabase.system.clear();
  await setupDrive();
  await storeOfflineSession({ userId: scope.userId, sessionId: scope.sessionId, expiresAt: expiresAt() });
  await (await capturePublishedCatalog(scope, 'sight-singing', signal()))([score]);
});
afterEach(() => vi.unstubAllGlobals());

it('requires the verified session, drive, question and exact version, and rejects corrupted bytes', async () => {
  const copy = await capturePublishedQuestionCopy(scope, score, signal());
  await copy.save(bytes, signal());
  expect(await copy.read()).toEqual(bytes);
  expect((await readPublishedQuestionCopies(scope))?.copies[0].question.canEdit).toBe(false);
  for (const wrong of [
    capturePublishedQuestionCopy(scope, { ...score, version: 2 }, signal()),
    capturePublishedQuestionCopy({ ...scope, choirId: 'elsewhere' }, score, signal()),
    capturePublishedQuestionCopy({ ...scope, sessionId: 'elsewhere' }, score, signal()),
  ]) expect(await (await wrong).read()).toBeNull();
  const row = (await publishedQuestionFiles('user:singer').toArray()).find(record => record.blob)!;
  await localDatabase.system.put({ ...row, blob: new NodeBlob([new Uint8Array([1, 2, 3])]) as Blob });
  expect(await copy.read()).toBeNull();
});

it('invalidates obsolete copies and fences a pending save after replacement, deletion or cache cleanup', async () => {
  const copy = await capturePublishedQuestionCopy(scope, score, signal());
  await copy.save(bytes, signal());
  const version2 = { ...score, version: 2 };
  await (await capturePublishedCatalog(scope, 'sight-singing', signal()))([version2]);
  await copy.save(bytes, signal());
  expect(await copy.read()).toBeNull();
  expect((await readPublishedQuestionCopies(scope))?.copies).toEqual([]);

  const opened = await capturePublishedQuestionCopy(scope, version2, signal());
  await opened.save(bytes, signal());
  await clearLocalFiles({ ownerKey: (await setupDrive()).ownerKey, choirId: scope.choirId, scoreId: publishedQuestionStorageId(score.id) });
  await opened.save(bytes, signal());
  expect(await opened.read()).toBeNull();
  const newOpen = await capturePublishedQuestionCopy(scope, version2, signal());
  await newOpen.save(bytes, signal());
  expect(await newOpen.read()).toEqual(bytes);

  await recordPublishedQuestionChange(scope, 'sight-singing', score.id, null, signal());
  await newOpen.save(bytes, signal());
  expect(await newOpen.read()).toBeNull();
});

it('keeps separate exercise catalogs while sharing the copy store', async () => {
  const singingCopy = await capturePublishedQuestionCopy(scope, score, signal());
  await singingCopy.save(bytes, signal());
  await (await capturePublishedCatalog(scope, 'rhythm', signal()))([rhythm]);
  const rhythmCopy = await capturePublishedQuestionCopy(scope, rhythm, signal());
  await rhythmCopy.save(bytes, signal());

  const list = async (type?: 'sight-singing' | 'rhythm') =>
    (await readPublishedQuestionCopies(scope, type))?.copies.map(copy => copy.question.id);
  expect(await list('sight-singing')).toEqual([score.id]);
  expect(await list('rhythm')).toEqual([rhythm.id]);
  expect(await list()).toHaveLength(2);

  await (await capturePublishedCatalog(scope, 'rhythm', signal()))([{ ...rhythm, version: 2 }]);
  await rhythmCopy.save(bytes, signal());
  expect(await rhythmCopy.read()).toBeNull();
  expect(await singingCopy.read()).toEqual(bytes);
  expect(await list()).toEqual([score.id]);

  const nextRhythm = await capturePublishedQuestionCopy(scope, { ...rhythm, version: 2 }, signal());
  await nextRhythm.save(bytes, signal());
  await forgetPublishedQuestionAccess(scope, signal());
  await nextRhythm.save(bytes, signal());
  expect(await list()).toEqual([]);
});

it('rolls back both catalogs and their copies if saving the second revocation fails', async () => {
  await (await capturePublishedCatalog(scope, 'rhythm', signal()))([rhythm]);
  const singingCopy = await capturePublishedQuestionCopy(scope, score, signal());
  const rhythmCopy = await capturePublishedQuestionCopy(scope, rhythm, signal());
  await singingCopy.save(bytes, signal());
  await rhythmCopy.save(bytes, signal());

  const failRhythmWrite = (_changes: object, key: string) => {
    if (key.endsWith('"rhythm-catalog"]')) throw new Error('catalog_write_failed');
  };
  localDatabase.system.hook('updating', failRhythmWrite);
  try {
    await expect(forgetPublishedQuestionAccess(scope, signal())).rejects.toThrow('catalog_write_failed');
  } finally {
    localDatabase.system.hook.updating.unsubscribe(failRhythmWrite);
  }

  expect(await singingCopy.read()).toEqual(bytes);
  expect(await rhythmCopy.read()).toEqual(bytes);
});

it('drops protected copies after denial and rejects storage reads across expiry, logout and user changes', async () => {
  const copy = await capturePublishedQuestionCopy(scope, score, signal());
  await copy.save(bytes, signal());
  const later = vi.spyOn(Date, 'now').mockReturnValue(expiresAt() + 1);
  expect(await copy.read()).toBeNull();
  later.mockRestore();

  const workspace = await setupDrive();
  await rememberDriveAccessRevoked(workspace, signal());
  expect(await copy.read()).toBeNull();
  expect(await readPublishedQuestionCopies(scope)).toBeNull();

  await setupDrive();
  await (await capturePublishedCatalog(scope, 'sight-singing', signal()))([score]);
  await copy.save(bytes, signal());
  await beginLogout(scope.userId, scope.sessionId);
  expect(await readPublishedQuestionCopies(scope)).toBeNull();
  await storeOfflineSession(null);
  expect(await publishedQuestionFiles(workspace.ownerKey).count()).toBe(0);

  const otherId = 'another-user';
  await activateAuthenticatedLocalOwner(otherId);
  await expect(copy.read()).rejects.toThrow('local_workspace_owner_changed');
  expect(await publishedQuestionFiles(`user:${otherId}`).count()).toBe(0);
});


it('discards copies on a replacement session and when another user signs in', async () => {
  const copy = await capturePublishedQuestionCopy(scope, score, signal());
  await copy.save(bytes, signal());

  const nextScope = { ...scope, sessionId: 'replacement-session' };
  await storeOfflineSession({ userId: nextScope.userId, sessionId: nextScope.sessionId, expiresAt: expiresAt() });
  expect(await copy.read()).toBeNull();
  expect(await publishedQuestionFiles('user:singer').count()).toBe(0);

  await (await capturePublishedCatalog(nextScope, 'sight-singing', signal()))([score]);
  const nextCopy = await capturePublishedQuestionCopy(nextScope, score, signal());
  await nextCopy.save(bytes, signal());
  expect(await nextCopy.read()).toEqual(bytes);

  await storeOfflineSession({ userId: 'other-user', sessionId: 'other-session', expiresAt: expiresAt() });
  await activateAuthenticatedLocalOwner('other-user');
  expect(await publishedQuestionFiles('user:singer').count()).toBe(0);
  expect(await readPublishedQuestionCopies({ ...scope, userId: 'other-user', sessionId: 'other-session' })).toBeNull();
});

it('keeps same-version edits through a late download and a catalog refresh', async () => {
  const pending = await capturePublishedQuestionCopy(scope, score, signal());
  const moved = { ...score, title: 'Coda', piece: { id: 'manual', name: 'Song' } };
  await recordPublishedQuestionChange(scope, 'sight-singing', score.id, moved, signal());
  await pending.save(bytes, signal());
  const cached = async () => (await readPublishedQuestionCopies(scope))?.copies[0].question;
  expect(await cached()).toMatchObject({ title: 'Coda', piece: moved.piece, canEdit: false });
  await (await capturePublishedCatalog(scope, 'sight-singing', signal()))([{ ...moved, piece: null }]);
  expect(await cached()).toMatchObject({ piece: null, canEdit: false });
  expect(await pending.read()).toEqual(bytes);
});

it('groups only by stable library identity within a drive, never by filename', () => {
  const linked = { ...score, scoreId: 'score', attachmentId: 'a', revision: 1 };
  const groups = pieceGroups([linked, { ...linked, id: 'two', revision: 2, first: 4, last: 6 },
    { ...linked, id: 'three', attachmentId: 'b' }, score, { ...linked, id: 'four', piece: null }]);
  expect(groups.map(group => group.items.map(item => item.id))).toEqual([[linked.id, 'two'], ['three'], [score.id, 'four']]);
});
