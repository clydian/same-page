import type { PracticeQuestionType, PublishedQuestion } from '../../shared/sight-singing';
import { diagnosticFetch, parseDiagnosticResponse } from '../diagnostics/diagnostics';
import { driveReadError, SettingsRequestError } from '../settings/settings-request';

export const publicPath = '/api/guest/sight-singing/questions';
export const publishedPath = (drive: string, type: PracticeQuestionType = 'sight-singing') => `/api/choirs/${encodeURIComponent(drive)}/${type}/questions`;

export function isSightSingingMemberDenied(error: unknown) {
  return error instanceof SettingsRequestError && (error.status === 401 || error.status === 403);
}

export async function readSightSinging<T>(path: string, schema: { parse(value: unknown): T }, lifetime?: AbortSignal, headers?: HeadersInit) {
  const deadline = AbortSignal.timeout(15_000);
  const signal = lifetime ? AbortSignal.any([lifetime, deadline]) : deadline;
  const response = await diagnosticFetch(path, { signal, headers });
  signal.throwIfAborted();
  if (!response.ok) throw await driveReadError(response);
  const data = await parseDiagnosticResponse(response, schema);
  signal.throwIfAborted();
  return data;
}

export function pieceRenamer({ choirId, exerciseType, userId }: { choirId: string; exerciseType: PracticeQuestionType; userId: string },
  refresh: () => void, publicPractice = false) {
  return async (anchor: PublishedQuestion, name: string) => {
    const response = await diagnosticFetch(`${publishedPath(choirId, exerciseType)}/${anchor.id}/piece${publicPractice ? '?audience=public' : ''}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json', 'x-same-page-owner-user-id': userId },
      body: JSON.stringify({ editToken: anchor.snapshot.editToken, name }),
    });
    refresh();
    return response.ok;
  };
}
