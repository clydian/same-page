CREATE INDEX paddle_live_subscriptions_payer ON paddle_live_subscriptions(owner_user_id, created_at DESC);
ALTER TABLE paddle_live_subscriptions ADD COLUMN purchase_terms_version TEXT;
