import type { RhythmResultSubmission } from '../../shared/rhythm-results';
import type { PracticeQuestionType } from '../../shared/sight-singing';
import {
  sightSingingLeaderboardSchema, sightSingingResultResponseSchema, sightSingingResultsResponseSchema,
  type SightSingingResultSubmission,
} from '../../shared/sight-singing-results';
import { diagnosticFetch, parseDiagnosticResponse } from '../diagnostics/diagnostics';
import { SettingsRequestError } from '../settings/settings-request';
import { readSightSinging } from './read';

const resultPath = (choirId: string, questionId: string, kind: PracticeQuestionType = 'sight-singing') =>
  `/api/choirs/${encodeURIComponent(choirId)}/${kind}/questions/${encodeURIComponent(questionId)}/results`;

export async function publishSightSingingResult(choirId: string, questionId: string, userId: string,
  result: SightSingingResultSubmission, signal?: AbortSignal) {
  const response = await diagnosticFetch(resultPath(choirId, questionId), {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', 'x-same-page-owner-user-id': userId },
    body: JSON.stringify(result),
  });
  if (!response.ok) throw new SettingsRequestError(response.status);
  const { published, standing } = await parseDiagnosticResponse(response, sightSingingResultResponseSchema);
  return { published, standing };
}

export type SightSingingResultFilters = { version?: number; voice?: string; speed?: SightSingingResultSubmission['speed'] };

export async function readSightSingingResults(choirId: string, questionId: string,
  { version, voice, speed }: SightSingingResultFilters, signal?: AbortSignal) {
  const query = new URLSearchParams({ badges: '1' });
  if (version !== undefined) query.set('version', String(version));
  if (voice) query.set('voice', voice);
  if (speed !== undefined) query.set('speed', String(speed));
  return readSightSinging(resultPath(choirId, questionId) + (query.size ? `?${query}` : ''), sightSingingResultsResponseSchema, signal);
}

export async function readSightSingingLeaderboard(choirId: string, signal?: AbortSignal) {
  return readSightSinging(`/api/choirs/${encodeURIComponent(choirId)}/sight-singing/leaderboard?badges=1`, sightSingingLeaderboardSchema, signal);
}

export async function withdrawSightSingingResult(choirId: string, questionId: string, userId: string, id: string, version: number, kind: PracticeQuestionType = 'sight-singing') {
  const query = new URLSearchParams({ version: String(version) });
  const response = await diagnosticFetch(`${resultPath(choirId, questionId, kind)}/${encodeURIComponent(id)}?${query}`, {
    method: 'DELETE', headers: { 'x-same-page-owner-user-id': userId },
  });
  if (!response.ok) throw new SettingsRequestError(response.status);
}

export async function publishRhythmResult(choirId: string, questionId: string, userId: string, result: RhythmResultSubmission, signal: AbortSignal) {
  const response = await diagnosticFetch(resultPath(choirId, questionId, 'rhythm'), {
    method: 'POST', signal, keepalive: true,
    headers: { 'content-type': 'application/json', 'x-same-page-owner-user-id': userId },
    body: JSON.stringify(result),
  });
  if (!response.ok) throw new SettingsRequestError(response.status);
}

export function readRhythmResults(choirId: string, questionId: string, version: number, voiceId: string, signal: AbortSignal) {
  const query = new URLSearchParams({ version: String(version), voiceId });
  return readSightSinging(`${resultPath(choirId, questionId, 'rhythm')}?${query}`, sightSingingResultsResponseSchema, signal);
}
