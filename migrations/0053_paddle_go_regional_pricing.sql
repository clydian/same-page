ALTER TABLE paddle_live_subscriptions
  ADD COLUMN pricing_model TEXT CHECK (pricing_model IS NULL OR (plan_key = 'go' AND pricing_model = 'go-country-v1'));

ALTER TABLE paddle_live_subscriptions
  ADD COLUMN settled_currency_code TEXT CHECK (settled_currency_code IS NULL OR settled_currency_code IN ('CNY', 'USD'));
