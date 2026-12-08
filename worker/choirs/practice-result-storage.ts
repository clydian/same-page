import type { Context } from 'hono';
import { z } from 'zod';
import type { PracticeQuestionType } from '../../src/shared/sight-singing';
import { AuthorizationError } from '../auth/authorization';
import { resolveContextPrincipal } from '../auth/context-principal';
import type { AppEnvironment } from '../env';
import { readPermissionMember } from '../permissions/access';

export const activeResultActor = `EXISTS (SELECT 1 FROM membership_capabilities actor JOIN choirs drive ON drive.id = actor.choir_id
  WHERE actor.id = ? AND drive.purged_at IS NULL AND drive.is_preview_entry = 0)`;

const resultTables = {
  'sight-singing': { receipt: 'sight_singing_result_receipts', best: 'sight_singing_best_results' },
  rhythm: { receipt: 'rhythm_result_receipts', best: 'rhythm_best_results' },
} satisfies Record<PracticeQuestionType, { receipt: string; best: string }>;

export const resultVersion = z.coerce.number().int().positive();
export const resultUuid = z.uuid();
const resultReference = z.object({ choirId: z.string().min(1), questionId: resultUuid, resultId: resultUuid, version: resultVersion });
const parseResultReference = (context: Context<AppEnvironment>) =>
  resultReference.safeParse({ ...context.req.param(), version: context.req.query('version') });

export function assertPracticeUser(context: Context<AppEnvironment>, userId: string, mode: 'optional' | 'required') {
  const expected = context.req.header('x-same-page-owner-user-id');
  if ((mode === 'required' || expected) && expected !== userId) throw new AuthorizationError();
}
export function readResultMember(context: Context<AppEnvironment>, choirId: string) {
  return resolveContextPrincipal(context).then(principal => readPermissionMember(context.env.DB, principal, choirId));
}
export async function readResultWriter(context: Context<AppEnvironment>, choirId: string) {
  const member = await readResultMember(context, choirId);
  assertPracticeUser(context, member.userId, 'required');
  return member;
}
export async function readOrdinaryPracticeMember(context: Context<AppEnvironment>, choirId: string) {
  const principal = await resolveContextPrincipal(context);
  return readPermissionMember(context.env.DB, principal, choirId, { excludePreview: true });
}

type ResultReceiptKey = {
  choirId: string;
  questionId: string;
  version: number;
  membershipId: string;
  resultId: string;
};

type EditionGuard = { sql: string; bindings: readonly (string | number)[] };

export function resultEdition(kind: PracticeQuestionType, choirId: string, questionId: string, version: number | null): EditionGuard {
  return {
    sql: `EXISTS (SELECT 1 FROM sight_singing_question_versions edition
      JOIN sight_singing_questions question ON question.choir_id = edition.choir_id AND question.id = edition.question_id
      WHERE edition.choir_id = ? AND edition.question_id = ? AND question.exercise_type = ?${version === null ? '' : ' AND edition.version = ?'})`,
    bindings: version === null ? [choirId, questionId, kind] : [choirId, questionId, kind, version],
  };
}

export async function hasResultEdition(db: D1Database, membershipId: string, edition: EditionGuard) {
  const row = await db.prepare(`SELECT ${activeResultActor} AS active, ${edition.sql} AS available`)
    .bind(membershipId, ...edition.bindings).first<{ active: number; available: number }>();
  if (!row?.active) throw new AuthorizationError();
  return row.available === 1;
}

export function readResultReceipt(kind: PracticeQuestionType) {
  return async (context: Context<AppEnvironment>) => {
    context.header('Cache-Control', 'no-store');
    const reference = parseResultReference(context);
    if (!reference.success) return context.json({ error: 'invalid_result' }, 400);
    const { choirId, questionId, resultId, version } = reference.data, db = context.env.DB;
    const member = await readResultWriter(context, choirId);
    const row = await db.prepare(`SELECT ${activeResultActor} AS active, EXISTS (SELECT 1 FROM ${resultTables[kind].receipt}
      WHERE choir_id = ? AND question_id = ? AND version = ? AND membership_id = ? AND id = ?) AS saved`)
      .bind(member.id, choirId, questionId, version, member.id, resultId).first<{ active: number; saved: number }>();
    if (!row?.active) throw new AuthorizationError();
    return row.saved === 1 ? context.body(null, 204) : context.json({ error: 'result_receipt_not_found' }, 404);
  };
}

export function withdrawPracticeResult(kind: PracticeQuestionType) {
  return async (context: Context<AppEnvironment>) => {
    const { choirId: driveId } = context.req.param();
    const member = await readResultWriter(context, driveId);
    const reference = parseResultReference(context);
    if (!reference.success) return context.json({ error: 'invalid_result' }, 400);
    const { choirId, questionId, resultId, version } = reference.data;
    const edition = resultEdition(kind, choirId, questionId, version);
    const db = context.env.DB;
    const removeFrom = (table: string) => db.prepare(`DELETE FROM ${table}
      WHERE choir_id = ? AND question_id = ? AND version = ? AND id = ? AND membership_id = ?
      AND ${activeResultActor} AND ${edition.sql}`)
      .bind(choirId, questionId, version, resultId, member.id, member.id, ...edition.bindings);
    const standard = removeFrom(resultTables[kind].best);
    if (kind === 'rhythm') await db.batch([standard, removeFrom('rhythm_speed_best_results')]);
    else await standard.run();
    return context.body(null, 204, { 'Cache-Control': 'no-store' });
  };
}

export async function prepareResultReceipt(
  db: D1Database, kind: PracticeQuestionType, key: ResultReceiptKey,
  fields: readonly (string | number | boolean)[], edition: EditionGuard,
) {
  const { choirId, questionId, version, membershipId, resultId } = key;
  const table = resultTables[kind].receipt;
  // Stored receipts must still match the original ordered tuple on retry.
  const bytes = new TextEncoder().encode(JSON.stringify([version, ...fields]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const claim = crypto.randomUUID();
  const identity = [choirId, questionId, resultId];
  // Withdrawal keeps the receipt, so a retry cannot republish the old take.
  const insert = db.prepare(`INSERT INTO ${table}(choir_id, question_id, version, membership_id, id, fingerprint, claim)
    SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${activeResultActor} AND ${edition.sql}
    ON CONFLICT(choir_id, question_id, id) DO NOTHING`)
    .bind(choirId, questionId, version, membershipId, resultId, fingerprint, claim, membershipId, ...edition.bindings);
  const receipt = `FROM ${table} WHERE choir_id = ? AND question_id = ? AND id = ?`;

  return {
    insert,
    // Only the request which inserted the receipt may promote the take.
    promotion: { sql: `${receipt} AND claim = ?`, bindings: [...identity, claim] },
    verified: {
      sql: `EXISTS (SELECT 1 ${receipt} AND membership_id = ? AND fingerprint = ? AND ${activeResultActor})`,
      bindings: [...identity, membershipId, fingerprint, membershipId],
    },
  };
}
