const subscriptionPaid = `s.phase = 'subscribed' AND s.provider_state IN ('active', 'past_due') AND EXISTS (
  SELECT 1 FROM paddle_live_payments p WHERE p.account_id = s.id AND p.refunded = 0 AND p.starts_at <= ? AND p.ends_at > ?
 )`;
const goPaid = `s.purchase_mode = 'one_time' AND EXISTS (
  SELECT 1 FROM paddle_go_paid_terms p WHERE p.drive_id = s.drive_id AND p.starts_at <= ? AND p.ends_at > ?
)`;

// Keep a single quota snapshot across consecutive paid terms.
const newGoGrant = `s.purchase_mode = 'one_time' AND s.id = (
  SELECT paid_account.id FROM paddle_live_subscriptions paid_account
  JOIN paddle_live_payments p ON p.account_id = paid_account.id
  WHERE paid_account.drive_id = s.drive_id AND paid_account.purchase_mode = 'one_time'
    AND p.refunded = 0 AND p.starts_at <= ? AND p.ends_at > ?
  ORDER BY paid_account.created_at, paid_account.id LIMIT 1
) AND NOT EXISTS (SELECT 1 FROM paddle_live_subscriptions current_grant
  WHERE current_grant.drive_id = s.drive_id AND current_grant.entitled = 1)`;

export function reconcileLiveEntitlements(db: D1Database, scope: { accountId: string } | { driveId: string } | null, now = Date.now()) {
  const where = scope ? ("accountId" in scope ? "s.id = ?" : "s.drive_id = ?") : "1 = 1";
  const bindings = scope ? ["accountId" in scope ? scope.accountId : scope.driveId] : [];
  return [
    db.prepare(`UPDATE paddle_live_subscriptions AS s SET entitled = 0
      WHERE ${where} AND s.entitled = 1 AND NOT ((${subscriptionPaid}) OR (${goPaid}))`).bind(...bindings, now, now, now, now),
    db.prepare(`UPDATE paddle_live_subscriptions AS s SET entitled = 1,
      prior_plan = (SELECT plan FROM choirs WHERE id = s.drive_id),
      prior_storage_bytes = (SELECT storage_limit_bytes FROM choirs WHERE id = s.drive_id),
      prior_member_limit = (SELECT member_limit FROM choirs WHERE id = s.drive_id),
      prior_score_limit = (SELECT score_limit FROM choirs WHERE id = s.drive_id)
      WHERE ${where} AND s.entitled = 0 AND ((${subscriptionPaid}) OR (${newGoGrant}))
      AND EXISTS (SELECT 1 FROM choirs WHERE id = s.drive_id AND purged_at IS NULL)`).bind(...bindings, now, now, now, now),
  ];
}

// Follow uninterrupted coverage; refunds leave other orders' paid dates intact.
export const goCoverage = `WITH RECURSIVE coverage(ends_at) AS (
  SELECT ends_at FROM paddle_go_paid_terms WHERE drive_id = ?1 AND starts_at <= ?2 AND ends_at > ?2
  UNION
  SELECT p.ends_at FROM coverage c JOIN paddle_go_paid_terms p
    ON p.drive_id = ?1 AND p.starts_at <= c.ends_at AND p.ends_at > c.ends_at
)`;

export function readGoExpiry(db: D1Database, driveId: string, now = Date.now()) {
  return db.prepare(`${goCoverage} SELECT MAX(ends_at) AS expiry FROM coverage`).bind(driveId, now).first<number>("expiry");
}
