const paid = `s.phase = 'subscribed' AND s.provider_state IN ('active', 'past_due') AND EXISTS (
  SELECT 1 FROM paddle_live_payments p WHERE p.account_id = s.id AND p.refunded = 0 AND p.starts_at <= ? AND p.ends_at > ?
)`;

export function reconcileLiveEntitlements(db: D1Database, scope: { accountId: string } | { driveId: string } | null, now = Date.now()) {
  const where = scope ? ("accountId" in scope ? "s.id = ?" : "s.drive_id = ?") : "1 = 1";
  const bindings = scope ? ["accountId" in scope ? scope.accountId : scope.driveId] : [];
  return [
    db.prepare(`UPDATE paddle_live_subscriptions AS s SET entitled = 0
      WHERE ${where} AND s.entitled = 1 AND NOT (${paid})`).bind(...bindings, now, now),
    db.prepare(`UPDATE paddle_live_subscriptions AS s SET entitled = 1,
      prior_plan = (SELECT plan FROM choirs WHERE id = s.drive_id),
      prior_storage_bytes = (SELECT storage_limit_bytes FROM choirs WHERE id = s.drive_id),
      prior_member_limit = (SELECT member_limit FROM choirs WHERE id = s.drive_id),
      prior_score_limit = (SELECT score_limit FROM choirs WHERE id = s.drive_id)
      WHERE ${where} AND s.entitled = 0 AND ${paid}
      AND EXISTS (SELECT 1 FROM choirs WHERE id = s.drive_id AND purged_at IS NULL)`).bind(...bindings, now, now),
  ];
}
