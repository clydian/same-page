import type { PracticeQuestionType } from '../../src/shared/sight-singing';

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
