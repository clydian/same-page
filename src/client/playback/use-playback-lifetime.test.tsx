import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { attachmentFetch } from '../score-library/attachments/request';
import { holdUpdate } from '../updates/update-safety';
import { playbackStore, startPlayback, stopPlayback, type PlaybackSource } from './playback-store';
import { acquirePlaybackPreparation, clearPlaybackPreparations } from './playback-preparation';
import { usePlaybackLifetime } from './use-playback-lifetime';

vi.mock('../score-library/attachments/request', () => ({ attachmentFetch: vi.fn() }));
vi.mock('../updates/update-safety', () => ({ holdUpdate: vi.fn() }));
const releaseUpdate = vi.fn();
const inputSource: PlaybackSource = {
  choirId: 'drive', ownerKey: 'user:one', sessionId: 'session',
  score: { id: 'score', choirId: 'drive', fileName: 'a.pdf', updatedAt: 1, currentVersion: { id: 'v', sha256: 'hash', etag: 'etag', versionNumber: 1, sizeBytes: 10, pageCount: 1, createdAt: 1 } },
  attachment: { id: 'audio', scoreId: 'score', name: 'a.wav', kind: 'audio', url: null, sizeBytes: 5, revision: 1, updatedAt: 1, trashExpiresAt: null },
};
let source: PlaybackSource;
function Probe({ source }: { source: PlaybackSource }) { usePlaybackLifetime(source); return null; }
beforeEach(() => { vi.clearAllMocks(); vi.mocked(holdUpdate).mockReturnValue(releaseUpdate); startPlayback(inputSource); source = playbackStore.getSnapshot()!; });
afterEach(() => { cleanup(); stopPlayback(); clearPlaybackPreparations(); });

it.each([[401, 'unauthorized'], [403, 'forbidden'], [404, 'attachment_not_found']] as const)('stops playback on a confirmed %s', async (status, error) => {
  vi.mocked(attachmentFetch).mockResolvedValue(Response.json({ error }, { status }));
  const lease = acquirePlaybackPreparation(source);
  lease.save('fence', new Uint8Array([1]));
  render(<Probe source={source} />);
  await waitFor(() => expect(playbackStore.getSnapshot()).toBeNull());
  const next = acquirePlaybackPreparation(source);
  expect(next.read('fence')).toBeUndefined();
  next.release();
});

it('retains loaded practice after a bare gateway status and checks again on focus', async () => {
  vi.mocked(attachmentFetch).mockResolvedValueOnce(new Response(null, { status: 403 })).mockResolvedValue(Response.json({ error: 'forbidden' }, { status: 403 }));
  render(<Probe source={source} />);
  await act(async () => {});
  expect(playbackStore.getSnapshot()).toBe(source);
  act(() => window.dispatchEvent(new Event('focus')));
  await waitFor(() => expect(playbackStore.getSnapshot()).toBeNull());
});

it.each(['replacement','audio'])('a late denial cannot stop a fresh session for %s and update leases are released', async id => {
  let resolveOld!: (response: Response) => void;
  vi.mocked(attachmentFetch).mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; })).mockResolvedValue(new Response(null));
  const view = render(<Probe source={source} />);
  startPlayback({ ...source, attachment: { ...source.attachment, id } });
  const replacement = playbackStore.getSnapshot()!;
  view.rerender(<Probe source={replacement} />);
  await act(async () => resolveOld(Response.json({ error: 'forbidden' }, { status: 403 })));
  expect(playbackStore.getSnapshot()).toBe(replacement);
  expect(releaseUpdate).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(releaseUpdate).toHaveBeenCalledTimes(2);
});
