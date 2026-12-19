import type { drivePaidPlanIds } from "../../src/shared/drive-paid-plans";

const subscriptionPaid = `s.phase = 'subscribed' AND s.provider_state IN ('active', 'past_due') AND EXISTS (
  SELECT 1 FROM paddle_live_payments p WHERE p.account_id = s.id AND p.refunded = 0 AND p.starts_at <= ? AND p.ends_at > ?
 )`;
const oneTimePaid = `s.purchase_mode = 'one_time' AND EXISTS (
  SELECT 1 FROM paddle_live_paid_terms p WHERE p.drive_id = s.drive_id AND p.plan_key = s.plan_key
    AND p.starts_at <= ? AND p.ends_at > ?
)`;

// Keep the quota snapshot across consecutive terms of the same plan.
const newOneTimeGrant = `s.purchase_mode = 'one_time' AND s.id = (
  SELECT p.account_id FROM paddle_live_paid_terms p
  WHERE p.drive_id = s.drive_id AND p.starts_at <= ? AND p.ends_at > ?
  ORDER BY p.starts_at, p.account_id LIMIT 1
) AND NOT EXISTS (SELECT 1 FROM paddle_live_subscriptions current_grant
  WHERE current_grant.drive_id = s.drive_id AND current_grant.entitled = 1)`;

export function reconcileLiveEntitlements(db: D1Database, scope: { accountId: string } | { driveId: string } | null, now = Date.now()) {
  const where = scope ? ("accountId" in scope ? "s.id = ?" : "s.drive_id = ?") : "1 = 1";
  const bindings = scope ? ["accountId" in scope ? scope.accountId : scope.driveId] : [];
  return [
    db.prepare(`UPDATE paddle_live_subscriptions AS s SET entitled = 0
      WHERE ${where} AND s.entitled = 1 AND NOT ((${subscriptionPaid}) OR (${oneTimePaid}))`).bind(...bindings, now, now, now, now),
    db.prepare(`UPDATE paddle_live_subscriptions AS s SET entitled = 1,
      prior_plan = (SELECT plan FROM choirs WHERE id = s.drive_id),
      prior_storage_bytes = (SELECT storage_limit_bytes FROM choirs WHERE id = s.drive_id),
      prior_member_limit = (SELECT member_limit FROM choirs WHERE id = s.drive_id),
      prior_score_limit = (SELECT score_limit FROM choirs WHERE id = s.drive_id)
      WHERE ${where} AND s.entitled = 0 AND ((${subscriptionPaid}) OR (${newOneTimeGrant}))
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

export function readOneTimeTerms(db: D1Database, driveId: string, now = Date.now()) {
  return db.prepare(`WITH RECURSIVE terms AS (
    SELECT plan_key, starts_at, ends_at FROM paddle_live_paid_terms WHERE drive_id = ?1 AND ends_at > ?2
  ), coverage(plan_key, ends_at) AS (
    SELECT plan_key, ends_at FROM terms WHERE starts_at <= ?2
    UNION
    SELECT p.plan_key, p.ends_at FROM coverage c JOIN terms p
      ON p.plan_key = c.plan_key AND p.starts_at <= c.ends_at AND p.ends_at > c.ends_at
  ), active AS (SELECT plan_key, ends_at FROM coverage ORDER BY ends_at DESC LIMIT 1)
  SELECT (SELECT plan_key FROM active) AS plan, (SELECT ends_at FROM active) AS expiry,
    (SELECT plan_key FROM paddle_live_subscriptions
      WHERE drive_id = ?1 AND purchase_mode = 'one_time' AND entitled = 1) AS granted_plan,
    (SELECT MAX(ends_at) FROM terms) AS horizon,
    (SELECT MIN(starts_at) FROM terms WHERE plan_key = 'plus' AND starts_at > ?2) AS next_plus`)
    .bind(driveId, now).first<{
      plan: "go" | "plus" | null;
      granted_plan: typeof drivePaidPlanIds[number] | null;
      expiry: number | null;
      horizon: number | null;
      next_plus: number | null;
    }>();
}
