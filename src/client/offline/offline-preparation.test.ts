import { Blob as NodeBlob } from 'node:buffer';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { OfflinePreparation, revokeOfflinePreparationIdentity } from './offline-score';
import { localDatabase } from '../platform/local-database';
import { activateAuthenticatedLocalOwner, createLocalWorkspace, experienceOwnerKey, resolveLocalWorkspace } from '../platform/local-workspace';
import { clearLocalFiles } from './local-files';
import { sha256Hex, findVerifiedOfflineScore } from './offline-score-verification';

const clients: OfflinePreparation[] = [];
beforeEach(async () => {
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('navigator', { onLine: true, serviceWorker: { getRegistration: async () => ({ active: {} }) } });
  await localDatabase.open();
});
afterEach(() => { clients.splice(0).forEach(client => client.dispose()); vi.unstubAllGlobals(); });
async function fixture(userId: string | null = null) {
  const workspace = await resolveLocalWorkspace({ authenticatedUserId: userId, choirId: 'drive', scoreId: 'score' });
  const bytes = new TextEncoder().encode('%PDF-1.7 fixture');
  const score = { id: 'score', choirId: 'drive', fileName: 'sample.pdf', updatedAt: 1, currentVersion: { id: 'v1', versionNumber: 1, sizeBytes: bytes.byteLength, sha256: await sha256Hex(bytes.buffer), etag: 'v1', pageCount: 1, createdAt: 1 } };
  let finish!: () => void;
  let signal: AbortSignal | null | undefined;
  let downloads = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    if (input.endsWith('/pdf')) { downloads++; signal = init?.signal; await new Promise<void>(resolve => { finish = resolve; }); return new Response(bytes); }
    if (input.endsWith('/layers')) return Response.json({ layers: [{ id: '00000000-0000-4000-8000-000000000001', kind: 'shared', sharedSlot: 'E', name: 'E', sortOrder: 0, subscribed: true, subscriptionSource: 'product', displayColor: '#a12652', colorSource: 'product', adminDefaultColor: '#a12652', driveSubscribed: null, driveColorOverride: null, scoreSubscriptionOverride: null, canEdit: false }], sharedLayerRevision: 0, permissions: { canManageLayers: false } });
    if (input.includes('/annotations?')) return Response.json({ cursor: 0, objects: [] });
    return new Response(null, { status: 404 });
  }));
  const client = (target = score, scope = workspace, identity = userId) => { const value = new OfflinePreparation(scope, target, identity); clients.push(value); return value; };
  return { workspace, score, bytes, client, finish: () => finish(), takeFinish: () => finish, signal: () => signal, downloads: () => downloads };
}

it.each(['cleanup', 'session loss'])('fences a detached library open after %s', async reason => {
  const f = await fixture('a');
  const workspace = createLocalWorkspace(experienceOwnerKey(f.workspace.ownerKey), 'drive', 'score');
  const opened = f.client(f.score, workspace);
  let resume!: () => void;
  const provideBytes = vi.fn(() => new Promise<Uint8Array>(resolve => { resume = () => resolve(f.bytes); }));
  const pending = opened.prepare('opened', provideBytes);
  opened.dispose();
  await vi.waitFor(() => expect(provideBytes).toHaveBeenCalledOnce());
  if (reason === 'cleanup') await clearLocalFiles(workspace);
  else revokeOfflinePreparationIdentity('a');
  resume();
  expect((await pending).phase).not.toBe('ready');
  expect(await findVerifiedOfflineScore(workspace)).toBeNull();
  expect(f.downloads()).toBe(0);
});
it('shares an automatic preparation with explicit intent and completes after both callers leave', async () => {
  const f = await fixture();
  const reader = f.client();
  const automatic = reader.prepare('automatic');
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  const list = f.client();
  const explicit = list.prepare('explicit');
  await vi.waitFor(() => expect(list.getSnapshot().phase).toBe('preparing'));
  reader.dispose(); list.dispose();
  expect(f.signal()?.aborted).toBe(false);
  f.finish();
  expect((await explicit).phase).toBe('ready');
  expect((await automatic).phase).toBe('ready');
  expect(f.downloads()).toBe(1);
  expect((await findVerifiedOfflineScore(f.workspace))?.versionId).toBe('v1');
});

it('only cancels when the final automatic requester leaves; an old completion cannot replace a retry', async () => {
  const f = await fixture();
  const first = f.client(), second = f.client();
  const old = first.prepare('automatic');
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  const joined = second.prepare('automatic');
  first.dispose();
  expect(f.signal()?.aborted).toBe(false);
  second.dispose();
  expect(f.signal()?.aborted).toBe(true);
  const finishOld = f.takeFinish();
  const retry = f.client();
  const fresh = retry.prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(2));
  finishOld();
  expect((await old).phase).toBe('cancelled');
  expect((await joined).phase).toBe('cancelled');
  expect(retry.getSnapshot().phase).toBe('preparing');
  f.finish();
  expect((await fresh).phase).toBe('ready');
});

it('fences a pending explicit download on file cleanup, but a new explicit request can prepare again', async () => {
  const { clearLocalFiles } = await import('./local-files');
  const f = await fixture();
  const client = f.client();
  const old = client.prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  await clearLocalFiles({ ownerKey: f.workspace.ownerKey, choirId: 'drive', scoreId: 'score' });
  f.finish();
  expect((await old).phase).not.toBe('ready');
  expect(await findVerifiedOfflineScore(f.workspace)).toBeNull();
  const fresh = client.prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(2));
  f.finish();
  expect((await fresh).phase).toBe('ready');
});

it('does not cancel preparations outside the cleaned score', async () => {
  const { clearLocalFiles } = await import('./local-files');
  const f = await fixture();
  const pending = f.client().prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  await clearLocalFiles({ ownerKey: f.workspace.ownerKey, choirId: 'drive', scoreId: 'other' });
  f.finish();
  expect((await pending).phase).toBe('ready');
});

it('rejects remembered user identity and invalidates A to B to A requests', async () => {
  const f = await fixture('a');
  expect((await f.client(f.score, f.workspace, null).prepare('explicit')).phase).toBe('failed');
  expect(f.downloads()).toBe(0);
  const oldClient = f.client();
  const old = oldClient.prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  await activateAuthenticatedLocalOwner('b');
  await activateAuthenticatedLocalOwner('a');
  f.finish();
  expect((await old).phase).not.toBe('ready');
  expect(await findVerifiedOfflineScore(f.workspace)).toBeNull();
  expect((await oldClient.prepare('explicit')).phase).toBe('failed');
});

it('revokes explicit tasks and pending requests when the online identity is lost', async () => {
  const f = await fixture('a');
  const client = f.client();
  const pending = client.prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  revokeOfflinePreparationIdentity('a');
  expect(f.signal()?.aborted).toBe(true);
  f.finish();
  expect((await pending).phase).toBe('cancelled');
  expect((await client.prepare('explicit')).phase).toBe('failed');
});

it('never observes another version or score as the requested copy', async () => {
  const f = await fixture();
  const pending = f.client().prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  const version = f.client({ ...f.score, currentVersion: { ...f.score.currentVersion, id: 'v2' } });
  const other = f.client({ ...f.score, id: 'other' }, createLocalWorkspace(f.workspace.ownerKey, 'drive', 'other'));
  f.finish();
  expect((await pending).phase).toBe('ready');
  expect(version.getSnapshot().phase).toBe('idle');
  expect(other.getSnapshot().phase).toBe('idle');
});

it('another score waiting to capture its fence cannot retain an unowned automatic task', async () => {
  const { captureOfflineFileFence } = await import('./local-files');
  const f = await fixture();
  const reader = f.client();
  const pending = reader.prepare('automatic');
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  const scope = createLocalWorkspace(f.workspace.ownerKey, 'drive', 'other');
  let release!: (value: string) => void;
  const other = new OfflinePreparation(scope, { ...f.score, id: 'other' }, null, new Promise(resolve => { release = resolve; }));
  clients.push(other);
  const otherPending = other.prepare('automatic');
  reader.dispose();
  expect(f.signal()?.aborted).toBe(true);
  f.finish();
  expect((await pending).phase).toBe('cancelled');
  other.dispose();
  release(await captureOfflineFileFence(scope));
  expect((await otherPending).phase).toBe('cancelled');
});

it('different versions download independently and a late old version cannot replace the new activation', async () => {
  const f = await fixture();
  const old = f.client().prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  const finishOld = f.takeFinish();
  const current = f.client({ ...f.score, currentVersion: { ...f.score.currentVersion, id: 'v2' } });
  const fresh = current.prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(2));
  f.finish();
  expect((await fresh).phase).toBe('ready');
  finishOld();
  expect((await old).phase).toBe('failed');
  expect(current.getSnapshot()).toMatchObject({ phase: 'ready', record: { versionId: 'v2' } });
  expect((await findVerifiedOfflineScore(f.workspace))?.versionId).toBe('v2');
});

it('an explicit download survives the displayed PDF byte provider becoming unavailable on exit', async () => {
  const f = await fixture();
  const pending = f.client().prepare('explicit', () => Promise.reject(new Error('document destroyed')));
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  f.finish();
  expect((await pending).phase).toBe('ready');
});

it('cleanup also fences an explicit request still waiting for its initial context', async () => {
  const { captureOfflineFileFence, clearLocalFiles } = await import('./local-files');
  const f = await fixture();
  const initialFence = await captureOfflineFileFence(f.workspace);
  let release!: (value: string) => void;
  const client = new OfflinePreparation(f.workspace, f.score, null, new Promise(resolve => { release = resolve; }));
  clients.push(client);
  const pending = client.prepare('explicit');
  await clearLocalFiles({ ownerKey: f.workspace.ownerKey, choirId: 'drive', scoreId: 'score' });
  release(initialFence);
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  f.finish();
  expect((await pending).phase).not.toBe('ready');
  expect(await findVerifiedOfflineScore(f.workspace)).toBeNull();
});

it('prepares a cleaned healthy score when rewriting another score file would fail, with no queued drafts', async () => {
  const { clearLocalFiles } = await import('./local-files');
  const f = await fixture();
  const first = f.client().prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  f.finish();
  expect((await first).phase).toBe('ready');
  const otherScope = createLocalWorkspace(f.workspace.ownerKey, 'drive', 'other');
  const other = f.client({ ...f.score, id: 'other' }, otherScope).prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(2));
  f.finish();
  expect((await other).phase).toBe('ready');
  await clearLocalFiles(f.workspace);
  expect(await localDatabase.annotationOutbox.count()).toBe(0);
  const bulkPut = localDatabase.offlineScores.bulkPut.bind(localDatabase.offlineScores);
  const injection = vi.spyOn(localDatabase.offlineScores, 'bulkPut').mockImplementation((records, ...args) => {
    if (records.some(record => record.scoreId === 'other')) throw new DOMException('unreadable file', 'NotFoundError');
    return bulkPut(records, ...args);
  });
  try {
    const retry = f.client().prepare('explicit');
    await vi.waitFor(() => expect(f.downloads()).toBe(3));
    f.finish();
    expect((await retry).phase).toBe('ready');
    expect((await findVerifiedOfflineScore(f.workspace))?.versionId).toBe('v1');
  } finally { injection.mockRestore(); }
});

it('reports annotation preparation separately from verified PDF bytes and never certifies a partial copy', async () => {
  const f = await fixture();
  const originalFetch = fetch;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) =>
    input.endsWith('/layers') ? new Response(null, { status: 403 }) : originalFetch(input, init)));
  const pending = f.client().prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  f.finish();
  expect(await pending).toEqual({ phase: 'failed', reason: 'annotations' });
  expect(await findVerifiedOfflineScore(f.workspace)).toBeNull();
});

it.each(['write', 'readback'])('keeps the previous verified version after a device %s failure', async failure => {
  const f = await fixture();
  expect((await f.client().prepare('explicit', async () => f.bytes)).phase).toBe('ready');
  const next = { ...f.score, currentVersion: { ...f.score.currentVersion, id: 'v2' } };
  const fault = failure === 'write'
    ? vi.spyOn(localDatabase.offlineScores, 'put').mockRejectedValueOnce(new DOMException('Quota', 'QuotaExceededError'))
    : vi.spyOn(NodeBlob.prototype, 'arrayBuffer').mockRejectedValueOnce(new DOMException('Unreadable', 'NotReadableError'));
  try {
    expect(await f.client(next).prepare('explicit', async () => f.bytes)).toEqual({ phase: 'failed', reason: 'storage' });
  } finally { fault.mockRestore(); }
  expect((await findVerifiedOfflineScore(f.workspace))?.versionId).toBe('v1');
});

it('isolates a malformed sibling snapshot and can replace a file whose snapshot is missing', async () => {
  const f = await fixture();
  const first = f.client().prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  f.finish();
  expect((await first).phase).toBe('ready');
  await localDatabase.offlineSnapshots.clear();
  const sibling = createLocalWorkspace(f.workspace.ownerKey, 'drive', 'other');
  await localDatabase.offlineSnapshots.put({ ...sibling, key: 'malformed', annotationSnapshot: JSON.parse('{"layers":null,"annotations":null}') });
  const retry = f.client().prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(2));
  f.finish();
  expect((await retry).phase).toBe('ready');
  expect((await findVerifiedOfflineScore(f.workspace))?.versionId).toBe('v1');
  expect(await localDatabase.offlineSnapshots.get('malformed')).toBeDefined();
});

it('cancels an automatic preparation even when the displayed PDF byte provider never resolves', async () => {
  const f = await fixture();
  const client = f.client();
  const provider = vi.fn(() => new Promise<Uint8Array>(() => {}));
  const pending = client.prepare('automatic', provider);
  await vi.waitFor(() => expect(provider).toHaveBeenCalled());
  client.dispose();
  expect(await pending).toEqual({ phase: 'cancelled' });
  expect(f.downloads()).toBe(0);
});

it('reports a whole-preparation deadline during stalled notes as a timeout, not a PDF download failure', async () => {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const deadlines = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('deadline', 'TimeoutError')), ms);
    return controller.signal;
  });
  const originalFetch = fetch;
  let layersRequested = false;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    if (input.endsWith('/layers')) { layersRequested = true; return new Promise<Response>(() => {}); }
    return originalFetch(input, init);
  }));
  try {
    const pending = f.client().prepare('explicit');
    await vi.waitFor(() => expect(f.downloads()).toBe(1));
    await vi.advanceTimersByTimeAsync(150_000);
    f.finish();
    await vi.waitFor(() => expect(layersRequested).toBe(true));
    await vi.advanceTimersByTimeAsync(30_001);
    expect(await pending).toEqual({ phase: 'failed', reason: 'timeout' });
    expect(await findVerifiedOfflineScore(f.workspace)).toBeNull();
  } finally { deadlines.mockRestore(); vi.useRealTimers(); }
});

it('reports real download bytes, verifies before readiness and saves attachment metadata without its body', async () => {
  const f = await fixture();
  const original = globalThis.fetch;
  const attachment = { id: 'audio', scoreId: 'score', name: '示范.mp3', kind: 'audio', url: null, sizeBytes: 50000000, revision: 1, updatedAt: 1, trashExpiresAt: null };
  let releaseDirectory!: (response: Response) => void;
  const directory = new Promise<Response>(resolve => { releaseDirectory = resolve; });
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => String(input).includes('/attachments?') ? directory : original(input, init));
  vi.stubGlobal('fetch', fetcher);
  const client = f.client();
  const states: ReturnType<typeof client.getSnapshot>[] = [];
  client.subscribe(() => states.push(client.getSnapshot()));
  const pending = client.prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  f.finish();
  expect((await pending).phase).toBe('ready');
  expect(states).toEqual(expect.arrayContaining([
    expect.objectContaining({ phase: 'preparing', stage: 'download', loadedBytes: f.score.currentVersion.sizeBytes, totalBytes: f.score.currentVersion.sizeBytes }),
    expect.objectContaining({ phase: 'preparing', stage: 'verify' }),
    expect.objectContaining({ phase: 'preparing', stage: 'save' }),
  ]));
  const { readAttachmentDirectory } = await import('../score-library/attachments/attachment-directory');
  releaseDirectory(Response.json({ attachments: [attachment] }));
  await vi.waitFor(async () => expect(await readAttachmentDirectory(f.workspace, f.score)).toEqual([attachment]));
  expect(fetcher.mock.calls.some(([input]) => String(input).includes('/attachments/audio/file'))).toBe(false);
});

it.each(['automatic', 'explicit'] as const)('rejects %s preparation without downloading when no offline shell is active', async intent => {
  const f = await fixture();
  navigator.serviceWorker.getRegistration = async () => undefined;
  const originalFetch = fetch;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => String(input).endsWith('/pdf')
    ? new Response(new TextEncoder().encode('%PDF-1.7 fixture')) : originalFetch(input, init));
  vi.stubGlobal('fetch', fetcher);
  expect(await f.client().prepare(intent)).toEqual({ phase: 'failed', reason: 'download' });
  expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith('/pdf'))).toEqual([]);
  expect(await findVerifiedOfflineScore(f.workspace)).toBeNull();
});

it('rechecks the offline shell after downloading before activating a copy', async () => {
  const f = await fixture();
  const pending = f.client().prepare('explicit');
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  navigator.serviceWorker.getRegistration = async () => undefined;
  f.finish();
  expect(await pending).toEqual({ phase: 'failed', reason: 'download' });
  expect(await findVerifiedOfflineScore(f.workspace)).toBeNull();
});

it('finishes a detached first open when the shell activates, without fetching the PDF again', async () => {
  const f = await fixture();
  const registration = { active: null as object | null };
  let activate!: () => void;
  const ready = new Promise(resolve => { activate = () => { registration.active = {}; resolve(registration); }; });
  const getRegistration = vi.fn(async () => registration);
  vi.stubGlobal('navigator', { onLine: true, serviceWorker: { getRegistration, ready } });
  const opened = f.client();
  const pending = opened.prepare('opened', async () => f.bytes);
  opened.dispose();
  await vi.waitFor(() => expect(getRegistration).toHaveBeenCalled());
  expect(await findVerifiedOfflineScore(f.workspace)).toBeNull();
  activate();
  expect((await pending).phase).toBe('ready');
  expect(f.downloads()).toBe(0);
});

it('waits past a temporary asset router even if the real installer starts later', async () => {
  const f = await fixture();
  const router = { scriptURL: location.origin + '/app/sw.js?assets=first' };
  const installer = Object.assign(new EventTarget(), { scriptURL: location.origin + '/app/sw.js', state: 'installing' });
  const registration = Object.assign(new EventTarget(), { active: router, installing: null as typeof installer | null });
  const listen = vi.spyOn(registration, 'addEventListener');
  vi.stubGlobal('navigator', { onLine: true, serviceWorker: { getRegistration: async () => registration } });
  const saved = f.client().prepare('automatic', async () => f.bytes);
  await vi.waitFor(() => expect(listen).toHaveBeenCalled());
  registration.installing = installer;
  registration.dispatchEvent(new Event('updatefound'));
  registration.active = installer;
  installer.state = 'activated';
  installer.dispatchEvent(new Event('statechange'));
  expect((await saved).phase).toBe('ready');
});
