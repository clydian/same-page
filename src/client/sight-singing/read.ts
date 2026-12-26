import type { PracticeQuestionType } from '../../shared/sight-singing';
import { diagnosticFetch, parseDiagnosticResponse } from '../diagnostics/diagnostics';
import { driveReadError, SettingsRequestError } from '../settings/settings-request';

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
