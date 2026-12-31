import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ScoreSummary } from '../../shared/scores';
import type { OnlineIdentityState } from '../auth/application-identity';
import { diagnosticFetch } from '../diagnostics/diagnostics';
import { ReaderPracticeLauncher } from './reader-practice-launcher';

let onlineState: OnlineIdentityState;
vi.mock('../auth/application-identity', () => ({ useApplicationIdentity: () => ({
  onlineState, authenticatedSessionId: onlineState === 'authenticated' ? 'session' : null, authenticatedUserId: onlineState === 'authenticated' ? 'review' : null,
}) }));
vi.mock('../diagnostics/diagnostics', () => ({ diagnosticFetch: vi.fn() }));
const fetchMock = vi.mocked(diagnosticFetch);
const score: ScoreSummary = { id: 'score', choirId: 'drive', fileName: '排练.pdf', updatedAt: 1, attachmentCount: 2, musicXmlCount: 1, currentVersion: { id: 'version', versionNumber: 1, sizeBytes: 100, sha256: 'a'.repeat(64), etag: 'v', pageCount: 1, createdAt: 1 } };
const source = { score, choirId: 'drive', ownerKey: 'user:review', sessionId: 'session' };
const audio = { id: 'audio', scoreId: score.id, name: '排练.wav', kind: 'audio', source: 'user', url: null, sizeBytes: 10, revision: 1, updatedAt: 1, trashExpiresAt: null };
const props = { source, availability: 'online' as const, canUpload: false, onOpenChange: vi.fn(), onChanged: vi.fn() };
const empty = '这份乐谱还没有可播放的谱面。';
beforeEach(() => { fetchMock.mockReset(); onlineState = 'authenticated'; });

it('keeps the reader entry visible and loads the directory only when opened', async () => {
  let resolve!: (response: Response) => void;
  fetchMock.mockReturnValue(new Promise<Response>(yes => { resolve = yes; }));
  const { rerender } = render(<ReaderPracticeLauncher {...props} open={false} />);
  await act(() => vi.dynamicImportSettled());
  expect(screen.getByRole('button', { name: '播放乐谱' })).toBeVisible();
  expect(fetchMock).not.toHaveBeenCalled();
  rerender(<ReaderPracticeLauncher {...props} open />);
  expect(await screen.findByText('正在读取练习谱…')).toBeVisible();
  expect(screen.queryByText(empty)).toBeNull();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  await act(async () => resolve(Response.json({ attachments: [audio] })));
  expect(await screen.findByText(empty)).toBeVisible();
  expect(screen.getByText('请有权限的成员上传 MusicXML 或 MXL 附件。')).toBeVisible();
  expect(screen.queryByRole('button', { name: '上传 MusicXML 或 MXL 附件' })).toBeNull();
});

it('offers upload for a known empty summary while the directory request stalls', async () => {
  fetchMock.mockReturnValueOnce(new Promise<Response>(() => {}));
  render(<ReaderPracticeLauncher {...props} source={{ ...source, score: { ...score, musicXmlCount: 0 } }} canUpload open />);
  const upload = await screen.findByRole('button', { name: '上传 MusicXML 或 MXL 附件' });
  fireEvent.click(upload);
  expect(screen.getByRole('dialog', { name: '添加可播放乐谱' })).toBeVisible();
  expect(screen.getByLabelText('选择附件文件')).toHaveAttribute('accept', '.musicxml,.xml,.mxl');
});

it('withdraws upload when a background read confirms access was revoked', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ error: 'forbidden' }, { status: 403 }));
  render(<ReaderPracticeLauncher {...props} source={{ ...source, score: { ...score, musicXmlCount: 0 } }} canUpload open />);
  expect(await screen.findByText('暂时无法读取练习谱。')).toBeVisible();
  expect(screen.queryByRole('button', { name: '上传 MusicXML 或 MXL 附件' })).toBeNull();
});

it('opens a single playable file directly after retrying a directory error', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ attachments: [{ ...audio, id: 'xml', name: '练习.xml', kind: 'musicxml' }] }));
  const onPlay = vi.fn();
  render(<ReaderPracticeLauncher {...props} onPlay={onPlay} open />);
  const retry = await screen.findByRole('button', { name: '重试' });
  expect(screen.queryByText(empty)).toBeNull();
  fireEvent.click(retry);
  await waitFor(() => expect(onPlay).toHaveBeenCalledExactlyOnceWith({ ...source, attachment: expect.objectContaining({ id: 'xml' }) }));
});

it('shows an unavailable list when the session service is unreachable and the device has no cached directory', async () => {
  onlineState = 'unreachable';
  render(<ReaderPracticeLauncher {...props} open />);
  expect(await screen.findByText('这份练习谱尚未完成离线准备，请联网打开后重试。')).toBeVisible();
  expect(screen.queryByText('正在读取练习谱…')).toBeNull();
  expect(screen.queryByText(empty)).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('restores practice choices for a retained PDF with no attachment counters after an offline refresh', async () => {
  const { localDatabase } = await import('../platform/local-database');
  const { activateAuthenticatedLocalOwner, createLocalWorkspace } = await import('../platform/local-workspace');
  const { captureAttachmentDirectoryWrite } = await import('../score-library/attachments/attachment-directory');
  const { playbackStore, stopPlayback } = await import('./playback-store');
  await localDatabase.open();
  const owner = await activateAuthenticatedLocalOwner('review');
  const xml = { ...audio, id: 'xml', name: '练习.xml', kind: 'musicxml' as const, source: 'user' as const };
  await (await captureAttachmentDirectoryWrite(createLocalWorkspace(owner, 'drive', 'score')))(score, [xml], new AbortController().signal);
  const retained = { ...score, updatedAt: 999, attachmentCount: undefined, musicXmlCount: undefined };
  const retainedSource = { ...source, score: retained };
  const { rerender } = render(<ReaderPracticeLauncher {...props} source={retainedSource} availability="offline" open />);
  await waitFor(() => expect(playbackStore.getSnapshot()?.attachment.id).toBe('xml'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
  stopPlayback();
  fetchMock.mockReturnValueOnce(new Promise<Response>(() => {}));
  rerender(<ReaderPracticeLauncher {...props} key="next" source={retainedSource} availability="online" open />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  await waitFor(() => expect(playbackStore.getSnapshot()?.attachment.id).toBe('xml'));
  stopPlayback();
  expect(screen.queryByRole('status')).toBeNull();
  rerender(<ReaderPracticeLauncher {...props} source={retainedSource} availability="unavailable" open />);
  expect(screen.queryByRole('button', { name: '练习.xml' })).toBeNull();
  expect(await screen.findByText('暂时无法读取练习谱。')).toBeVisible();
});

it('keeps distinct same-name versions but excludes duplicates, trash and other scores', async () => {
  const xml = { ...audio, kind: 'musicxml', name: '合唱.mxl', id: 'one' };
  fetchMock.mockResolvedValueOnce(Response.json({ attachments: [
    audio, xml, { ...xml, revision: 2 }, { ...xml, id: 'two' },
    { ...xml, id: 'deleted', trashExpiresAt: 123 }, { ...xml, id: 'other', scoreId: 'elsewhere' },
  ] }));
  const onPlay = vi.fn();
  render(<ReaderPracticeLauncher {...props} onPlay={onPlay} open />);
  const choices = await screen.findAllByRole('button', { name: /合唱/ });
  expect(choices).toHaveLength(2);
  expect(choices[0]).toHaveAccessibleName('合唱.mxl (1)');
  expect(choices[1]).toHaveAccessibleName('合唱.mxl (2)');
  fireEvent.click(choices[0]);
  expect(onPlay).toHaveBeenCalledExactlyOnceWith({ ...source, attachment: { ...xml, revision: 2 } });
});
