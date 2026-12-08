import { rhythmLeaderboardSchema, rhythmResultsResponseSchema, type RhythmResultSubmission } from '../../shared/rhythm-results';
import type { PracticeQuestionType } from '../../shared/sight-singing';
import {
  sightSingingLeaderboardSchema, sightSingingResultResponseSchema, sightSingingResultsResponseSchema,
  type SightSingingResultSubmission,
} from '../../shared/sight-singing-results';
import { diagnosticFetch, parseDiagnosticResponse } from '../diagnostics/diagnostics';
import { SettingsRequestError } from '../settings/settings-request';
import { readSightSinging } from './read';

export type PracticeResultSaveStatus = 'saved' | 'unconfirmed' | 'failed';

const resultPath = (choirId: string, questionId: string, kind: PracticeQuestionType = 'sight-singing') =>
  `/api/choirs/${encodeURIComponent(choirId)}/${kind}/questions/${encodeURIComponent(questionId)}/results`;

export async function savePracticeResult(choirId: string, questionId: string, userId: string,
  result: SightSingingResultSubmission | RhythmResultSubmission, lifetime: AbortSignal) {
  const rhythm = 'delay' in result;
  const path = resultPath(choirId, questionId, rhythm ? 'rhythm' : 'sight-singing');
  const owner = { 'x-same-page-owner-user-id': userId };
  try {
    const response = await diagnosticFetch(path, {
      method: 'POST', signal: AbortSignal.any([lifetime, AbortSignal.timeout(30_000)]), keepalive: rhythm,
      headers: { ...owner, 'content-type': 'application/json' }, body: JSON.stringify(result),
    });
    if (!response.ok) throw new SettingsRequestError(response.status);
    if (!rhythm) await parseDiagnosticResponse(response, sightSingingResultResponseSchema);
    return true;
  } catch (error) {
    lifetime.throwIfAborted();
    if (error instanceof SettingsRequestError && error.status < 500) throw error;
  }
  // Only this attempt's receipt proves the save. A ranking may omit it even
  // when the server accepted it, and neither case warrants posting again.
  const query = new URLSearchParams({ version: String(result.version) });
  const receipt = await diagnosticFetch(`${path}/${encodeURIComponent(result.id)}?${query}`, {
    headers: owner, cache: 'no-store', signal: AbortSignal.any([lifetime, AbortSignal.timeout(9_000)]),
  }).catch(() => null);
  lifetime.throwIfAborted();
  if (receipt?.status === 401 || receipt?.status === 403) throw new SettingsRequestError(receipt.status);
  return receipt?.status === 204;
}

export type SightSingingResultFilters = { version?: number; voice?: string; voiceId?: string; speed?: SightSingingResultSubmission['speed'] };

export async function readSightSingingResults(choirId: string, questionId: string,
  { version, voice, voiceId, speed }: SightSingingResultFilters, signal?: AbortSignal) {
  const query = new URLSearchParams({ badges: '1' });
  if (version !== undefined) query.set('version', String(version));
  if (voice) query.set('voice', voice);
  if (voiceId) query.set('voiceId', voiceId);
  if (speed !== undefined) query.set('speed', String(speed));
  const results = await readSightSinging(`${resultPath(choirId, questionId)}?${query}`, sightSingingResultsResponseSchema, signal);
  // Older Workers ignore the ID filter. An unfiltered rank would give the wrong position.
  if (voiceId && results.voiceId !== voiceId) throw new Error('Voice ranking unavailable');
  return results;
}

export async function readSightSingingLeaderboard(choirId: string, signal?: AbortSignal) {
  return readSightSinging(`/api/choirs/${encodeURIComponent(choirId)}/sight-singing/leaderboard?badges=1`, sightSingingLeaderboardSchema, signal);
}

export function readRhythmLeaderboard(choirId: string, signal?: AbortSignal) {
  return readSightSinging(`/api/choirs/${encodeURIComponent(choirId)}/rhythm/leaderboard?speed=all`, rhythmLeaderboardSchema, signal);
}

export async function withdrawSightSingingResult(choirId: string, questionId: string, userId: string, id: string, version: number, kind: PracticeQuestionType = 'sight-singing') {
  const query = new URLSearchParams({ version: String(version) });
  const response = await diagnosticFetch(`${resultPath(choirId, questionId, kind)}/${encodeURIComponent(id)}?${query}`, {
    method: 'DELETE', headers: { 'x-same-page-owner-user-id': userId },
  });
  if (!response.ok) throw new SettingsRequestError(response.status);
}

export async function readRhythmResults(choirId: string, questionId: string, version: number, voiceId: string,
  speed: SightSingingResultFilters['speed'], signal: AbortSignal) {
  const rate = speed ?? 'all';
  const query = new URLSearchParams({ version: String(version), voiceId, badges: '1', speed: String(rate) });
  const results = await readSightSinging(`${resultPath(choirId, questionId, 'rhythm')}?${query}`, rhythmResultsResponseSchema, signal);
  if (results.speed !== rate && !(rate === 1 && results.speed === undefined)) throw new Error('Speed ranking unavailable');
  return results;
}
