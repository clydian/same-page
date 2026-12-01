import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { rhythmResultSubmissionSchema, rhythmVoiceIdSchema } from '../../src/shared/rhythm-results';
import { AuthorizationError } from '../auth/authorization';
import { resolveContextPrincipal } from '../auth/context-principal';
import type { AppEnvironment } from '../env';
import { readPermissionMember } from '../permissions/access';
import { limitDriveMutation } from '../security/drive-rate-limit';
import { activeResultActor } from './sight-singing-results';

const path = '/choirs/:choirId/rhythm/questions/:questionId/results';
const versionNumber = z.coerce.number().int().positive();
const uuid = z.uuid();
const rhythmEdition = `EXISTS (SELECT 1 FROM sight_singing_question_versions edition
  JOIN sight_singing_questions question ON question.choir_id = edition.choir_id AND question.id = edition.question_id
  WHERE edition.choir_id = ? AND edition.question_id = ? AND edition.version = ? AND question.exercise_type = 'rhythm')`;

async function hasRhythmEdition(db: D1Database, actor: string, choirId: string, questionId: string, version: number) {
  const found = await db.prepare(`SELECT ${activeResultActor} AS active, ${rhythmEdition} AS available`)
    .bind(actor, choirId, questionId, version).first<{ active: number; available: number }>();
  if (!found?.active) throw new AuthorizationError();
  return found.available === 1;
}

export const rhythmResultRoutes = new Hono<AppEnvironment>();
rhythmResultRoutes.use(path, async (context, next) => { context.header('Cache-Control', 'no-store'); await next(); });

rhythmResultRoutes.get(path, async context => {
  const { choirId, questionId } = context.req.param(), db = context.env.DB;
  const member = await readPermissionMember(db, await resolveContextPrincipal(context), choirId);
  const version = versionNumber.safeParse(context.req.query('version'));
  const voice = rhythmVoiceIdSchema.safeParse(context.req.query('voiceId'));
  if (!uuid.safeParse(questionId).success || !version.success || !voice.success) return context.json({ error: 'invalid_question_version' }, 400);
  if (!await hasRhythmEdition(db, member.id, choirId, questionId, version.data)) return context.json({ error: 'question_version_not_found' }, 404);
  const listing = await db.prepare(`SELECT result.id, result.question_id AS questionId, result.version,
    result.score_hundredths / 100.0 AS score, 1 AS speed, result.voice_id AS voiceId, result.voice_name AS voiceName,
    singer.display_name AS displayName, result.membership_id = ? AS own
    FROM rhythm_best_results result JOIN membership_capabilities singer ON singer.choir_id = result.choir_id AND singer.id = result.membership_id
    WHERE result.choir_id = ? AND result.question_id = ? AND result.version = ? AND result.voice_id = ?
      AND ${activeResultActor}
    ORDER BY result.score_hundredths DESC, result.achieved_order`)
    .bind(member.id, choirId, questionId, version.data, voice.data, member.id).all<{ own: number }>();
  return context.json({ results: listing.results.map(row => ({ ...row, own: row.own === 1 })), voices: [] });
});

rhythmResultRoutes.post(path, bodyLimit({ maxSize: 4096 }), async context => {
  const { choirId, questionId } = context.req.param(), db = context.env.DB;
  const member = await readPermissionMember(db, await resolveContextPrincipal(context), choirId);
  if (context.req.header('x-same-page-owner-user-id') !== member.userId) throw new AuthorizationError();
  const input = rhythmResultSubmissionSchema.safeParse(await context.req.json().catch(() => null));
  if (!uuid.safeParse(questionId).success || !input.success) return context.json({ error: 'invalid_result' }, 400);
  const { id, version, score, voiceId, voiceName, delay } = input.data;
  if (!await hasRhythmEdition(db, member.id, choirId, questionId, version)) return context.json({ error: 'question_version_not_found' }, 404);
  const limited = await limitDriveMutation(context, member.userId, 'publish-rhythm-result', 30);
  if (limited) return limited;

  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([version, score, voiceId, voiceName, delay])));
  const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const claim = crypto.randomUUID();
  const receipt = db.prepare(`INSERT INTO rhythm_result_receipts(choir_id, question_id, version, membership_id, id, fingerprint, claim)
    SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${activeResultActor} AND ${rhythmEdition}
    ON CONFLICT(choir_id, question_id, id) DO NOTHING`)
    .bind(choirId, questionId, version, member.id, id, fingerprint, claim, member.id, choirId, questionId, version);
  const promote = db.prepare(`INSERT INTO rhythm_best_results(choir_id, question_id, version, membership_id, id, voice_id, voice_name, score_hundredths, achieved_order)
    SELECT choir_id, question_id, version, membership_id, id, ?, ?, ?, sequence
    FROM rhythm_result_receipts WHERE choir_id = ? AND question_id = ? AND id = ? AND claim = ?
    ON CONFLICT(choir_id, question_id, version, voice_id, membership_id) DO UPDATE SET
      id = excluded.id, voice_name = excluded.voice_name, score_hundredths = excluded.score_hundredths, achieved_order = excluded.achieved_order
    WHERE excluded.score_hundredths > rhythm_best_results.score_hundredths`)
    .bind(voiceId, voiceName, Math.round(score * 100), choirId, questionId, id, claim);
  const verify = db.prepare(`SELECT 1 FROM rhythm_result_receipts WHERE choir_id = ? AND question_id = ?
    AND id = ? AND membership_id = ? AND fingerprint = ? AND ${activeResultActor}`)
    .bind(choirId, questionId, id, member.id, fingerprint, member.id);
  const [, , status] = await db.batch([receipt, promote, verify]);
  if (status.results.length) return context.body(null, 204);
  if (!await hasRhythmEdition(db, member.id, choirId, questionId, version)) return context.json({ error: 'question_version_not_found' }, 404);
  return context.json({ error: 'result_conflict' }, 409);
});

rhythmResultRoutes.delete(`${path}/:resultId`, async context => {
  const { choirId, questionId, resultId } = context.req.param(), db = context.env.DB;
  const member = await readPermissionMember(db, await resolveContextPrincipal(context), choirId);
  if (context.req.header('x-same-page-owner-user-id') !== member.userId) throw new AuthorizationError();
  const version = versionNumber.safeParse(context.req.query('version'));
  if (!uuid.safeParse(questionId).success || !uuid.safeParse(resultId).success || !version.success) {
    return context.json({ error: 'invalid_result' }, 400);
  }
  await db.prepare(`DELETE FROM rhythm_best_results
    WHERE choir_id = ? AND question_id = ? AND version = ? AND id = ? AND membership_id = ?
    AND ${activeResultActor} AND ${rhythmEdition}`)
    .bind(choirId, questionId, version.data, resultId, member.id, member.id, choirId, questionId, version.data).run();
  return context.body(null, 204, { 'Cache-Control': 'no-store' });
});
