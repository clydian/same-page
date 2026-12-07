CREATE VIEW paddle_live_paid_terms AS
  SELECT s.drive_id, s.plan_key, s.id AS account_id, p.starts_at, p.ends_at
  FROM paddle_live_payments p JOIN paddle_live_subscriptions s ON p.account_id = s.id
  WHERE s.purchase_mode = 'one_time' AND p.refunded = 0;

DROP VIEW paddle_go_paid_terms;
CREATE VIEW paddle_go_paid_terms AS
  SELECT drive_id, starts_at, ends_at FROM paddle_live_paid_terms WHERE plan_key = 'go';
