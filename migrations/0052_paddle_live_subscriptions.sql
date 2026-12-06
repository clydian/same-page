CREATE TABLE paddle_live_subscriptions (
  id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL REFERENCES choirs(id) ON DELETE CASCADE,
  owner_membership_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  plan_key TEXT NOT NULL CHECK (plan_key IN ('go', 'plus', 'pro')),
  price_id TEXT NOT NULL,
  currency_code TEXT NOT NULL,
  unit_amount TEXT NOT NULL,
  tax_mode TEXT NOT NULL CHECK (tax_mode IN ('internal', 'external')),
  storage_bytes INTEGER NOT NULL,
  member_limit INTEGER NOT NULL,
  checkout_transaction_id TEXT UNIQUE,
  subscription_id TEXT UNIQUE,
  customer_id TEXT,
  phase TEXT NOT NULL CHECK (phase IN ('creating', 'ready', 'subscribed', 'closed', 'review')),
  provider_state TEXT,
  provider_updated_at INTEGER,
  cancel_at_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_end IN (0, 1)),
  entitled INTEGER NOT NULL DEFAULT 0 CHECK (entitled IN (0, 1)),
  prior_plan TEXT,
  prior_storage_bytes INTEGER,
  prior_member_limit INTEGER,
  prior_score_limit INTEGER,
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX one_live_subscription_per_drive ON paddle_live_subscriptions(drive_id) WHERE phase <> 'closed';

CREATE TABLE paddle_live_payments (
  transaction_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES paddle_live_subscriptions(id) ON DELETE CASCADE,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL CHECK (ends_at > starts_at),
  discount_id TEXT,
  total TEXT NOT NULL,
  refunded INTEGER NOT NULL CHECK (refunded IN (0, 1)),
  provider_updated_at INTEGER NOT NULL
);
CREATE INDEX live_payment_period ON paddle_live_payments(account_id, ends_at);

CREATE TRIGGER paddle_live_grant
AFTER UPDATE OF entitled ON paddle_live_subscriptions
WHEN NEW.entitled = 1 AND OLD.entitled = 0
BEGIN
  UPDATE choirs SET plan = 'configured',
    storage_limit_bytes = MAX(storage_limit_bytes, NEW.storage_bytes),
    score_limit = NULL,
    member_limit = CASE WHEN member_limit IS NULL THEN NULL ELSE MAX(member_limit, NEW.member_limit) END
  WHERE id = NEW.drive_id;
END;

CREATE TRIGGER paddle_live_restore
AFTER UPDATE OF entitled ON paddle_live_subscriptions
WHEN NEW.entitled = 0 AND OLD.entitled = 1
BEGIN
  UPDATE choirs SET
    plan = CASE WHEN plan = 'configured'
      AND storage_limit_bytes = MAX(OLD.prior_storage_bytes, OLD.storage_bytes)
      AND member_limit IS (CASE WHEN OLD.prior_member_limit IS NULL THEN NULL ELSE MAX(OLD.prior_member_limit, OLD.member_limit) END)
      AND score_limit IS NULL THEN
        CASE WHEN OLD.prior_plan = 'free' AND (
          (SELECT count(*) FROM choirs WHERE plan = 'free' AND purged_at IS NULL) >=
            (SELECT free_drive_limit FROM drive_platform_limits WHERE id = 1)
          OR EXISTS (
            SELECT 1 FROM choirs other JOIN memberships owner ON owner.id = other.owner_membership_id
            WHERE other.id <> OLD.drive_id AND other.plan = 'free' AND other.purged_at IS NULL
              AND owner.user_id = (SELECT m.user_id FROM choirs c JOIN memberships m ON m.id = c.owner_membership_id WHERE c.id = OLD.drive_id)
          )
        ) THEN 'configured' ELSE OLD.prior_plan END
      ELSE plan END,
    storage_limit_bytes = CASE WHEN storage_limit_bytes = MAX(OLD.prior_storage_bytes, OLD.storage_bytes)
      THEN OLD.prior_storage_bytes ELSE storage_limit_bytes END,
    member_limit = CASE WHEN member_limit IS (CASE WHEN OLD.prior_member_limit IS NULL THEN NULL ELSE MAX(OLD.prior_member_limit, OLD.member_limit) END)
      THEN OLD.prior_member_limit ELSE member_limit END,
    score_limit = CASE WHEN score_limit IS NULL THEN OLD.prior_score_limit ELSE score_limit END
  WHERE id = OLD.drive_id;
END;
