import type { Context } from 'hono';
import { z } from 'zod';
import type { PracticeQuestionType } from '../../src/shared/sight-singing';
import { AuthorizationError } from '../auth/authorization';
import { resolveContextPrincipal } from '../auth/context-principal';
import type { AppEnvironment } from '../env';
import { readPermissionMember } from '../permissions/access';

export const activeResultActor = `EXISTS (SELECT 1 FROM membership_capabilities actor JOIN choirs drive ON drive.id = actor.choir_id
  WHERE actor.id = ? AND drive.purged_at IS NULL AND drive.is_preview_entry = 0)`;

const receiptTables = {
  'sight-singing': 'sight_singing_result_receipts',
  rhythm: 'rhythm_result_receipts',
} satisfies Record<PracticeQuestionType, string>;

type ResultReceiptKey = {
  choirId: string;
  questionId: string;
  version: number;
  membershipId: string;
  resultId: string;
};

type EditionGuard = { sql: string; bindings: readonly (string | number)[] };

export function readResultReceipt(kind: PracticeQuestionType) {
  return async (context: Context<AppEnvironment>) => {
    const { choirId, questionId, resultId } = context.req.param();
    const version = z.coerce.number().int().positive().safeParse(context.req.query('version'));
    context.header('Cache-Control', 'no-store');
    if (!choirId || !z.uuid().safeParse(questionId).success || !z.uuid().safeParse(resultId).success || !version.success) {
      return context.json({ error: 'invalid_result' }, 400);
    }
    const db = context.env.DB;
    const member = await readPermissionMember(db, await resolveContextPrincipal(context), choirId);
    if (context.req.header('x-same-page-owner-user-id') !== member.userId) throw new AuthorizationError();
    const row = await db.prepare(`SELECT ${activeResultActor} AS active, EXISTS (SELECT 1 FROM ${receiptTables[kind]}
      WHERE choir_id = ? AND question_id = ? AND version = ? AND membership_id = ? AND id = ?) AS saved`)
      .bind(member.id, choirId, questionId, version.data, member.id, resultId).first<{ active: number; saved: number }>();
    if (!row?.active) throw new AuthorizationError();
    return row.saved === 1 ? context.body(null, 204) : context.json({ error: 'result_receipt_not_found' }, 404);
  };
}

export async function prepareResultReceipt(
  db: D1Database, kind: PracticeQuestionType, key: ResultReceiptKey,
  fields: readonly (string | number | boolean)[], edition: EditionGuard,
) {
  const { choirId, questionId, version, membershipId, resultId } = key;
  const table = receiptTables[kind];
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
