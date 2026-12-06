CREATE TABLE paddle_sandbox_upgrades (
  id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL UNIQUE REFERENCES choirs(id) ON DELETE CASCADE,
  owner_membership_id TEXT NOT NULL,
  price_id TEXT NOT NULL,
  expected_total TEXT NOT NULL,
  storage_bytes INTEGER NOT NULL,
  member_limit INTEGER NOT NULL,
  transaction_id TEXT UNIQUE,
  subscription_id TEXT UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('creating', 'ready', 'active', 'review')),
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);

CREATE TRIGGER paddle_sandbox_upgrade_grant
AFTER UPDATE OF state ON paddle_sandbox_upgrades
WHEN NEW.state = 'active' AND OLD.state = 'ready'
BEGIN
  UPDATE choirs SET plan = 'configured',
    storage_limit_bytes = MAX(storage_limit_bytes, NEW.storage_bytes),
    score_limit = NULL,
    member_limit = CASE WHEN member_limit IS NULL THEN NULL ELSE MAX(member_limit, NEW.member_limit) END
  WHERE id = NEW.drive_id;
END;
