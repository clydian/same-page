import { afterEach, expect, it, vi } from 'vitest';
import { acquirePlaybackPreparation, clearPlaybackPreparation, clearPlaybackPreparations } from './playback-preparation';
import { observeNavigationResponse, resetNavigation } from '../settings/navigation-events';
import type { PlaybackSource } from './playback-store';
const source: PlaybackSource = { ownerKey:'user:one', sessionId:'one', choirId:'drive', score:{id:'score',choirId:'drive',fileName:'a.pdf',updatedAt:1,currentVersion:{id:'v',versionNumber:1,sizeBytes:1,sha256:'hash',etag:'etag',pageCount:1,createdAt:1}},attachment:{id:'a',scoreId:'score',kind:'musicxml',name:'a.xml',url:null,revision:1,sizeBytes:1,updatedAt:1,trashExpiresAt:null} };
const fence = 'current-fence';
function retain(input: PlaybackSource, bytes: Uint8Array, prepared?: Parameters<ReturnType<typeof acquirePlaybackPreparation>['save']>[2]) {
  const lease = acquirePlaybackPreparation(input);
  lease.save(fence, bytes, prepared);
  lease.release();
}
function reopen(input = source) {
  const lease = acquirePlaybackPreparation(input);
  const result = lease.read(fence);
  lease.release();
  return result;
}

afterEach(() => { clearPlaybackPreparations(); vi.useRealTimers(); });
it('reuses preparation only in its owning session and attachment revision', () => {
  const bytes = new Uint8Array([1]);
  retain(source, bytes);
  expect(reopen()?.bytes).toBe(bytes);
  for (const next of [{ ...source, ownerKey: 'user:two' }, { ...source, sessionId: 'two' }, { ...source, choirId: 'other' }, { ...source, attachment: { ...source.attachment, revision: 2 } }]) {
    expect(reopen(next)).toBeUndefined();
  }
  resetNavigation();
  expect(reopen()).toBeUndefined();
});

it('evicts oversized and oldest idle preparations while keeping an active artifact', () => {
  const lease = acquirePlaybackPreparation(source);
  lease.save(fence, new Uint8Array([1]));
  for (let i = 0; i < 5; i++) retain({ ...source, attachment: { ...source.attachment, id: String(i) } }, new Uint8Array([i]));
  expect(reopen({ ...source, attachment: { ...source.attachment, id: '0' } })).toBeUndefined();
  expect(lease.read(fence)?.bytes).toEqual(new Uint8Array([1]));
  lease.release();
  retain(source, new Uint8Array(33 * 1024 * 1024));
  expect(reopen()).toBeUndefined();
});

it('orders a pending preparation by when it first saves data', () => {
  const pending = acquirePlaybackPreparation(source);
  const others = Array.from({ length: 4 }, (_, i) =>
    ({ ...source, attachment: { ...source.attachment, id: String(i) } }));
  for (const other of others) retain(other, new Uint8Array([1]));
  pending.save(fence, new Uint8Array([2]));
  pending.release();
  expect(reopen(others[0])).toBeUndefined();
  expect(reopen()?.bytes).toEqual(new Uint8Array([2]));
});

it('counts every independently prepared Opus score in the idle byte budget', () => {
  const score = { bytes: new Uint8Array(17 * 1024 * 1024), dynamicEventsByPart: [], partsWithExplicitDynamics: [], partsWithVoiceScopedDynamics: [] };
  const lease = acquirePlaybackPreparation(source);
  lease.save(fence, new Uint8Array([1]), { kind: 'opus', importInputVersion: 'flat-local-opus-v1', bytes: new Uint8Array(), scores: [score, score] });
  expect(lease.read(fence)).toBeDefined();
  lease.release();
  expect(reopen()).toBeUndefined();
});

it('starts idle expiry when the last active rehearsal releases its preparation', () => {
  vi.useFakeTimers();
  const lease = acquirePlaybackPreparation(source);
  lease.save(fence, new Uint8Array([1]));
  const other = acquirePlaybackPreparation(source);
  lease.release();
  vi.advanceTimersByTime(20 * 60_000);
  expect(other.read(fence)?.bytes).toEqual(new Uint8Array([1]));
  other.release();
  vi.advanceTimersByTime(299_999);
  expect(reopen()).toBeDefined();
  vi.advanceTimersByTime(300_000);
  expect(reopen()).toBeUndefined();
});

it('revokes both idle data and pending leases for the affected drive only', () => {
  const pendingSource = { ...source, attachment: { ...source.attachment, id: 'pending' } };
  const otherDrive = { ...source, choirId: 'other' };
  retain(source, new Uint8Array([1]));
  retain(otherDrive, new Uint8Array([2]));
  const pending = acquirePlaybackPreparation(pendingSource);
  observeNavigationResponse('/api/choirs/drive/memberships/member', { method: 'DELETE' }, new Response(null, { status: 204 }));
  expect(reopen()).toBeUndefined();
  expect(reopen(otherDrive)?.bytes).toEqual(new Uint8Array([2]));
  const replacement = acquirePlaybackPreparation(pendingSource);
  replacement.save(fence, new Uint8Array([3]));
  pending.save(fence, new Uint8Array([4]));
  pending.release();
  expect(replacement.read(fence)?.bytes).toEqual(new Uint8Array([3]));
  replacement.release();
});

it('a revoked or reset lease cannot recreate a cleared preparation with a late worker reply', () => {
  const lease = acquirePlaybackPreparation(source);
  lease.save(fence, new Uint8Array([1]));
  clearPlaybackPreparation(source);
  lease.save(fence, new Uint8Array([2]));
  lease.release();
  expect(reopen()).toBeUndefined();
  const second = acquirePlaybackPreparation(source);
  resetNavigation();
  second.save(fence, new Uint8Array([3]));
  second.release();
  expect(reopen()).toBeUndefined();
});

it('does not reuse prepared input across cleanup/denial/workspace epochs or unknown formats', () => {
  const lease = acquirePlaybackPreparation(source);
  lease.save('old-fence', new Uint8Array([1]));
  expect(lease.read(fence)).toBeUndefined();
  const prepared = { bytes: new Uint8Array([1]), importInputVersion: 'future-version', dynamicEventsByPart: [], partsWithExplicitDynamics: [], partsWithVoiceScopedDynamics: [] };
  lease.save(fence, new Uint8Array([1]), prepared);
  expect(lease.read(fence)).toBeUndefined();
  lease.release();
});
