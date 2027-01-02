import { Blob as NodeBlob } from 'node:buffer';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { musicXmlFiles } from '../platform/musicxml-files';
import { localDatabase } from '../platform/local-database';
import { activateAuthenticatedLocalOwner, createLocalWorkspace } from '../platform/local-workspace';
import { clearLocalFiles } from '../offline/local-files';
import { captureAttachmentDirectoryWrite } from '../score-library/attachments/attachment-directory';
import { beginLogout } from '../auth/logout-fence';
import { clearPrivateLocalDataAfterLogout } from '../auth/logout-local-data';
import { findOfflineVersion, pdfMapCache, captureMusicXmlAccess, readOfflineMusicXml, revokeOfflineMusicXml, prepareOfflineMusicXml } from './offline-musicxml';
import { resetNavigation } from '../settings/navigation-events';
import type { PlaybackSource } from './playback-store';
import { offlinePlayerAssetsReady, prepareOfflinePlayerAssets } from './offline-player-assets';
vi.mock('./offline-player-assets', () => ({ offlinePlayerAssetsReady: vi.fn(async () => true), prepareOfflinePlayerAssets: vi.fn(async () => {}) }));
vi.mock('../offline/offline-score-verification', async original => ({ ...await original<typeof import('../offline/offline-score-verification')>(), findVerifiedOfflineScore: vi.fn(async () => ({ versionId: 'v', sha256: 'hash' })) }));
const source: PlaybackSource = { ownerKey:'user:one',sessionId:'session',choirId:'drive',score:{id:'score',choirId:'drive',fileName:'a.pdf',updatedAt:1,attachmentCount:1,currentVersion:{id:'v',versionNumber:1,sizeBytes:1,sha256:'hash',etag:'etag',pageCount:1,createdAt:1}},attachment:{id:'a',scoreId:'score',kind:'musicxml',name:'a.xml',url:null,revision:1,sizeBytes:4,updatedAt:1,trashExpiresAt:null} };
const signal = () => new AbortController().signal;
const bytes = new Uint8Array([80,75,3,4]);
beforeEach(async () => {
 vi.stubGlobal('Blob',NodeBlob);
 vi.mocked(offlinePlayerAssetsReady).mockResolvedValue(true);
 await localDatabase.open();
 await activateAuthenticatedLocalOwner('one');
 const workspace = createLocalWorkspace('user:one' as never,'drive','score');
 await (await captureAttachmentDirectoryWrite(workspace))(source.score,[source.attachment],signal());
});
afterEach(() => vi.unstubAllGlobals());
it('persists original XML/MXL bytes across memory lifetimes, isolates revision and verifies stored contents',async()=>{
 await (await captureMusicXmlAccess(source,signal())).save(bytes);
 expect(await readOfflineMusicXml(source)).toEqual(bytes);
 expect(await readOfflineMusicXml({...source,score:{...source.score,attachmentCount:undefined,updatedAt:999}})).toEqual(bytes);
 expect(await readOfflineMusicXml({...source,attachment:{...source.attachment,revision:2}})).toBeNull();
 const record = (await musicXmlFiles({ownerKey:'user:one'}).toArray())[0];
 await localDatabase.system.put({...record,blob:new NodeBlob([new Uint8Array([0,0,0,0])]) as Blob});
 expect(await readOfflineMusicXml(source)).toBeNull();
});
it('requires one intact current XML from the matching directory, even if another is missing', async () => {
  const other = { ...source.attachment, id: 'other' };
  const versions = [other, source.attachment];
  const workspace = createLocalWorkspace('user:one' as never, 'drive', 'score');
  const key = 'saved-pdf';
  await localDatabase.offlineScores.put({ ...workspace, key, versionId: 'v', fileName: 'a.pdf', sha256: 'hash', pageCount: 1, blob: new Blob(['x']), active: 1, verifiedAt: 1 });
  await localDatabase.offlineSnapshots.put({ ...workspace, key, annotationSnapshot: { verifiedAt: 1, cursor: 0, layers: [], annotations: [] } });
  const save = await captureAttachmentDirectoryWrite(workspace);
  await save(source.score, versions, signal());
  expect(await findOfflineVersion(source, versions)).toBeUndefined();
  await (await captureMusicXmlAccess(source, signal())).save(bytes);
  expect(await findOfflineVersion(source, versions)).toBe(source.attachment);
  await save(source.score, [other, { ...source.attachment, revision: 2 }], signal());
  expect(await findOfflineVersion(source, versions)).toBeUndefined();
});

it('never lets a delayed save replace a newer revision', async () => {
  const old = await captureMusicXmlAccess(source, signal());
  const newer = await captureMusicXmlAccess({ ...source, attachment: { ...source.attachment, revision: 2 } }, signal());
  await newer.save(bytes);
  await expect(old.save(bytes)).rejects.toThrow('musicxml_superseded');
  expect(await newer.read()).toEqual(bytes);
  expect(await old.read()).toBeNull();
});

it('rejects late writes after file cleanup, denial, navigation reset and switching away and back',async()=>{
 for (const invalidate of [
  () => clearLocalFiles({ownerKey:'user:one' as never}),
  () => revokeOfflineMusicXml(source),
  async () => resetNavigation(),
  async () => { await activateAuthenticatedLocalOwner('two'); await localDatabase.open();
 await activateAuthenticatedLocalOwner('one'); },
 ]) {
  const { save } = await captureMusicXmlAccess(source,signal());
  await invalidate();
  await expect(save(bytes)).rejects.toThrow();
 }
 expect(await musicXmlFiles({ownerKey:'user:one'}).count()).toBe(0);
});
it('logout deletes XML without retaining it under the guest owner and fences pending writes',async()=>{
 const pending = await captureMusicXmlAccess(source,signal());
 await pending.save(bytes);
 await clearPrivateLocalDataAfterLogout();
 expect(await musicXmlFiles({ownerKey:'user:one'}).count()).toBe(0);
 await expect(pending.save(bytes)).rejects.toThrow();
});
it('does not certify partial resources; abort, quota failure and size mismatch preserve an existing revision',async()=>{
 const { save } = await captureMusicXmlAccess(source,signal()); await save(bytes);
 vi.mocked(offlinePlayerAssetsReady).mockResolvedValue(false);
 expect(await readOfflineMusicXml(source)).toBeNull();
 const controller=new AbortController(); const aborted=await captureMusicXmlAccess(source,controller.signal); controller.abort();
 await expect(aborted.save(bytes)).rejects.toThrow();
 await expect(save(new Uint8Array([1]))).rejects.toThrow('musicxml_size_mismatch');
 const put=vi.spyOn(localDatabase.system,'put').mockRejectedValueOnce(new DOMException('full','QuotaExceededError'));
 await expect(save(bytes)).rejects.toThrow('full'); put.mockRestore();
 vi.mocked(offlinePlayerAssetsReady).mockResolvedValue(true);
 expect(await readOfflineMusicXml(source)).toEqual(bytes);
});

it('captures navigation identity before async workspace reads can finish',async()=>{
 const capture=captureMusicXmlAccess(source,signal());resetNavigation();
 await expect(capture).rejects.toThrow('offline_identity_changed');
});

it('a persisted logout fence blocks both reads and late writes before cleanup starts',async()=>{
 const { save } = await captureMusicXmlAccess(source,signal());await save(bytes);
 await beginLogout('one','session');
 await expect(save(bytes)).rejects.toThrow('offline_identity_changed');
 await expect(readOfflineMusicXml(source)).rejects.toThrow('offline_identity_changed');
});

it('a late denial cannot clear a newly active navigation lifetime',async()=>{
 await (await captureMusicXmlAccess(source,signal())).save(bytes);
 const revocation=revokeOfflineMusicXml(source);resetNavigation();await revocation;
 expect(await readOfflineMusicXml(source)).toEqual(bytes);
});

it('separates raw local-byte integrity from the full offline eligibility check', async () => {
 await (await captureMusicXmlAccess(source,signal())).save(bytes);
 vi.mocked(offlinePlayerAssetsReady).mockResolvedValue(false);
 const access=await captureMusicXmlAccess(source,signal());
 expect(await access.read()).toEqual(bytes);
 expect(await readOfflineMusicXml(source)).toBeNull();
});
it.each(['cleanup','denial','owner'])('rejects an original whose asynchronous Blob read completes after %s', async change => {
 await (await captureMusicXmlAccess(source,signal())).save(bytes);
 const access=await captureMusicXmlAccess(source,signal());
 let complete!: (value:ArrayBuffer) => void;
 const arrayBuffer=vi.spyOn(NodeBlob.prototype,'arrayBuffer').mockImplementationOnce(()=>new Promise(done=>{complete=done;}));
 const pending=access.read();
 await vi.waitFor(()=>expect(arrayBuffer).toHaveBeenCalledOnce());
 if(change==='cleanup') await clearLocalFiles({ownerKey:'user:one' as never});
 else if(change==='denial') await revokeOfflineMusicXml(source);
 else {await activateAuthenticatedLocalOwner('two');await activateAuthenticatedLocalOwner('one');}
 complete(bytes.slice().buffer);
 await expect(pending).rejects.toThrow();
 arrayBuffer.mockRestore();
});
it('keeps the original for online reuse even if public offline asset preparation fails', async () => {
 const { save } = await captureMusicXmlAccess(source,signal());
 vi.mocked(prepareOfflinePlayerAssets).mockRejectedValueOnce(new Error('public_assets_unavailable'));
 await expect(prepareOfflineMusicXml(source,()=>save(bytes),signal())).rejects.toThrow('public_assets_unavailable');
 expect(await (await captureMusicXmlAccess(source,signal())).read()).toEqual(bytes);
});
it('background cancellation blocks a late raw write independently of the opening lifetime',async()=>{
 const access=await captureMusicXmlAccess(source,signal());
 const abort=new AbortController();abort.abort();
 await expect(access.save(bytes,abort.signal)).rejects.toMatchObject({name:'AbortError'});
 expect(await musicXmlFiles({ownerKey:'user:one'}).count()).toBe(0);
});
it.each(['owner','epoch'])('guards online source selection against a persisted %s change without a navigation reset',async change=>{
 const access=await captureMusicXmlAccess(source,signal());
 if(change==='owner') await activateAuthenticatedLocalOwner('two');
 else await localDatabase.system.put({key:'local-workspace:epoch',value:'replacement-session-epoch'});
 await expect(access.assertCurrent()).rejects.toThrow('local_workspace_owner_changed');
 await expect(access.save(bytes)).rejects.toThrow('local_workspace_owner_changed');
 expect(await musicXmlFiles({ownerKey:'user:one'}).count()).toBe(0);
});
it('reuses the completed public asset audit only inside one preparation while later offline reads audit independently',async()=>{
 const { save } = await captureMusicXmlAccess(source,signal());
 vi.mocked(prepareOfflinePlayerAssets).mockClear();vi.mocked(offlinePlayerAssetsReady).mockClear();
 await prepareOfflineMusicXml(source,()=>save(bytes),signal());
 expect(prepareOfflinePlayerAssets).toHaveBeenCalledOnce();
 expect(offlinePlayerAssetsReady).not.toHaveBeenCalled();
 expect(await readOfflineMusicXml(source)).toEqual(bytes);
 expect(offlinePlayerAssetsReady).toHaveBeenCalledOnce();
 vi.mocked(offlinePlayerAssetsReady).mockResolvedValue(false);
 expect(await readOfflineMusicXml(source)).toBeNull();
 expect(offlinePlayerAssetsReady).toHaveBeenCalledTimes(2);
});

it('checks all MusicXML identity fences in a single IndexedDB snapshot', async () => {
  const access = await captureMusicXmlAccess(source, signal());
  const transactions = vi.spyOn(localDatabase.core, 'transaction');
  try {
    await access.assertCurrent();
    expect(transactions).toHaveBeenCalledTimes(1);
  } finally {
    transactions.mockRestore();
  }
});

it('retains geometry only with the exact local XML and PDF version', async () => {
  const access = await captureMusicXmlAccess(source, signal());
  await access.save(bytes);
  const record = await musicXmlFiles({ ownerKey: 'user:one' }).first();
  const digest = JSON.parse(record!.value).sha256;
  const boxes = [{ page: 1, left: .1, right: .6, top: .2, bottom: .3 }];
  await pdfMapCache(source, digest, signal(), boxes);
  await access.save(bytes);
  expect(await pdfMapCache(source, digest, signal())).toEqual(boxes);
  const replacement = { ...source, score: { ...source.score, currentVersion: { ...source.score.currentVersion, id: 'v2' } } };
  expect(await pdfMapCache(replacement, digest, signal())).toBeUndefined();
  expect(await pdfMapCache(source, 'other', signal())).toBeUndefined();
  await revokeOfflineMusicXml(source);
  expect(await pdfMapCache(source, digest, signal(), boxes)).toBeUndefined();
  expect(await musicXmlFiles({ ownerKey: 'user:one' }).count()).toBe(0);
});
