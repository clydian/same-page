ALTER TABLE paddle_live_subscriptions ADD COLUMN purchase_mode TEXT NOT NULL DEFAULT 'subscription'
  CHECK (purchase_mode IN ('subscription', 'one_time'));
ALTER TABLE paddle_live_subscriptions ADD COLUMN product_id TEXT;
ALTER TABLE paddle_live_subscriptions ADD COLUMN confirming INTEGER NOT NULL DEFAULT 0 CHECK (confirming IN (0, 1));

CREATE INDEX live_one_time_by_drive ON paddle_live_subscriptions(drive_id, created_at, id)
  WHERE purchase_mode = 'one_time';

CREATE VIEW paddle_go_paid_terms AS
  SELECT s.drive_id, p.starts_at, p.ends_at FROM paddle_live_payments p
  JOIN paddle_live_subscriptions s ON p.account_id = s.id
  WHERE s.purchase_mode = 'one_time' AND p.refunded = 0;

CREATE TABLE paddle_go_expiry_reminders (
  drive_id TEXT NOT NULL REFERENCES choirs(id) ON DELETE CASCADE,
  membership_id TEXT NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  days_before INTEGER NOT NULL CHECK (days_before IN (7, 60)),
  PRIMARY KEY (drive_id, membership_id, expires_at, days_before)
);
