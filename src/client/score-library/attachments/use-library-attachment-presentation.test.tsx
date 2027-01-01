import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ScoreSummary } from '../../../shared/scores';
import type { ScoreAttachment } from '../../../shared/attachments';
import { localDatabase } from '../../platform/local-database';
import { resolveLocalWorkspace } from '../../platform/local-workspace';
import { captureAttachmentDirectoryWrite, readAttachmentDirectory } from './attachment-directory';
import { usePlaybackEntries } from '../../playback/use-playback-entries';
import { rememberPlayback, forgetPlayback } from '../../playback/verified-playback';
import { hasPlayback } from '../../playback/score-playback';
import { useLibraryAttachmentPresentation } from './use-library-attachment-presentation';

const legacy: ScoreSummary = { id: 'score', choirId: 'drive', fileName: '排练.pdf', updatedAt: 1, attachmentCount: 1, currentVersion: { id: 'version', versionNumber: 1, sizeBytes: 100, sha256: 'a'.repeat(64), etag: 'v', pageCount: 1, createdAt: 1 } };
const generated: ScoreAttachment = { id: 'xml', scoreId: legacy.id, name: '生成.xml', kind: 'musicxml', source: 'generated', url: null, sizeBytes: 10, revision: 1, updatedAt: 1, trashExpiresAt: null };
const userXml: ScoreAttachment = { ...generated, id: 'user-xml', source: 'user' };
const audio: ScoreAttachment = { ...generated, id: 'audio', name: '排练.wav', kind: 'audio', source: 'user' };
const collapsed = new Set<string>();
beforeEach(async () => { vi.restoreAllMocks(); await localDatabase.open(); });

it.each([
  { name: 'generated only', items: [generated], count: 0 },
  { name: 'generated, user XML and audio', items: [generated, userXml, audio], count: 2 },
  { name: 'user XML only', items: [userXml], count: 1 },
  { name: 'empty directory', items: [], count: 0 },
])('restores collapsed legacy $name presentation offline without changing raw summaries or directories', async ({ items, count }) => {
  const raw = { ...legacy, attachmentCount: items.length || 1 };
  const workspace = await resolveLocalWorkspace({ authenticatedUserId: 'user', choirId: 'drive', scoreId: 'score' });
  const save = await captureAttachmentDirectoryWrite(workspace);
  await save(raw, items, new AbortController().signal);
  const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
  const view = renderHook(() => useLibraryAttachmentPresentation('drive', [raw], collapsed, false, 'offline', 'user:user'));
  await waitFor(() => expect(view.result.current.forScore(raw).status).toBe('ready'));
  expect(view.result.current.forScore(raw)).toEqual({ status: 'ready', count, rows: items.filter(item => item.source !== 'generated') });
  expect(hasPlayback(raw, view.result.current.metadata.itemsFor(raw.id))).toBe(items.length > 0);
  expect(raw.attachmentCount).toBe(items.length || 1);
  expect(raw.hasGeneratedXml).toBeUndefined();
  expect(await readAttachmentDirectory(workspace, raw)).toEqual(items);
  expect(fetcher).not.toHaveBeenCalled();
});

it('does not infer playback availability from a directory for a different score revision', async () => {
  const workspace = await resolveLocalWorkspace({ authenticatedUserId: 'user', choirId: 'drive', scoreId: 'score' });
  const save = await captureAttachmentDirectoryWrite(workspace);
  await save(legacy, [generated], new AbortController().signal);
  const newer = { ...legacy, updatedAt: 2 };
  const view = renderHook(() => useLibraryAttachmentPresentation('drive', [newer], collapsed, false, 'offline', 'user:user'));
  await waitFor(() => expect(view.result.current.forScore(newer)).toEqual({ status: 'unavailable', rows: [], count: 1 }));
});

it('keeps modern collapsed summaries on demand without fetching their directories', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ attachments: [] }));
  const modern = { ...legacy, hasGeneratedXml: true, musicXmlCount: 1 };
  const view = renderHook(() => useLibraryAttachmentPresentation('drive', [modern], collapsed, true, 'online'));
  expect(view.result.current.forScore(modern)).toMatchObject({ rows: [], count: 0 });
  expect(fetcher).not.toHaveBeenCalled();
});

it('shows verified playback on the first render of a returning list only for the same owner and score revision', () => {
  const score = { ...legacy, musicXmlCount: 1 };
  rememberPlayback({ ownerKey: 'user:user', choirId: 'drive', sessionId: 'session', score }, generated);
  const view = renderHook(() => {
    const { metadata } = useLibraryAttachmentPresentation('drive', [score], collapsed, false, 'offline', 'user:user');
    const entry = usePlaybackEntries([score], metadata, 'user:user', 'session');
    const other = usePlaybackEntries([score], metadata, 'user:other', 'session');
    return [entry(score).offline, entry({ ...score, updatedAt: 2 }).offline, other(score).offline];
  });
  expect(view.result.current).toEqual([true, false, false]);
  view.unmount();
  forgetPlayback();
});
