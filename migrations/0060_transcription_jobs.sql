CREATE TABLE transcription_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  choir_id TEXT NOT NULL,
  membership_id TEXT NOT NULL,
  membership_revision INTEGER NOT NULL,
  score_id TEXT,
  version_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('running', 'ready', 'failed', 'cancelled', 'expired', 'revoked')),
  deadline_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  musicxml TEXT,
  started_at INTEGER NOT NULL,
  payer TEXT NOT NULL CHECK(payer IN ('personal','drive')),
  pages INTEGER NOT NULL CHECK(pages BETWEEN 1 AND 12),
  model TEXT NOT NULL, effort TEXT NOT NULL,
  session_id TEXT,
  poll_after INTEGER NOT NULL DEFAULT 0,
  CHECK ((score_id IS NULL) = (version_id IS NULL)),
  CHECK ((state = 'ready') = (musicxml IS NOT NULL))
);
CREATE INDEX transcription_jobs_expiry ON transcription_jobs(expires_at);

-- Keep the legacy permission JSON readable by deployed clients and rollbacks.
ALTER TABLE memberships ADD COLUMN spend_credits INTEGER NOT NULL DEFAULT 0 CHECK (spend_credits IN (0,1));
ALTER TABLE memberships ADD COLUMN grant_credits INTEGER NOT NULL DEFAULT 0 CHECK (grant_credits IN (0,1));
CREATE TRIGGER clear_credit_permissions AFTER UPDATE OF status ON memberships
WHEN NEW.status <> 'active' AND (NEW.spend_credits OR NEW.grant_credits)
BEGIN
  UPDATE memberships SET spend_credits=0, grant_credits=0 WHERE id=NEW.id;
END;

-- No opening grants. A missing ledger is a zero balance.
CREATE TABLE credit_entries (
  scope TEXT NOT NULL CHECK (scope IN ('personal','drive')),
  account_id TEXT NOT NULL,
  reference TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('grant','reserve','release')),
  delta INTEGER NOT NULL CHECK (typeof(delta)='integer' AND
    ((kind='reserve' AND delta<0) OR (kind<>'reserve' AND delta>0))),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (scope, account_id, reference, kind)
);
CREATE TRIGGER prevent_credit_overdraft BEFORE INSERT ON credit_entries
WHEN NEW.delta < 0 AND -NEW.delta > (SELECT COALESCE(sum(delta),0) FROM credit_entries
  WHERE scope=NEW.scope AND account_id=NEW.account_id)
BEGIN
  SELECT RAISE(ABORT,'insufficient_credits');
END;
CREATE TRIGGER forget_personal_credits AFTER DELETE ON user
BEGIN DELETE FROM credit_entries WHERE scope='personal' AND account_id=OLD.id; END;
CREATE TRIGGER forget_drive_credits AFTER DELETE ON choirs
BEGIN DELETE FROM credit_entries WHERE scope='drive' AND account_id=OLD.id; END;

-- A single row per attempt. No names, source text, session credentials or document content.
CREATE TABLE transcription_usage (
  job_id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, ended_at INTEGER,
  model TEXT NOT NULL, effort TEXT NOT NULL, pages INTEGER NOT NULL,
  source TEXT NOT NULL, outcome TEXT NOT NULL,
  input_tokens INTEGER, cached_input_tokens INTEGER, output_tokens INTEGER,
  reasoning_tokens INTEGER, recorded_cents INTEGER
);
CREATE INDEX transcription_usage_started ON transcription_usage(started_at);
CREATE UNIQUE INDEX transcription_active ON transcription_jobs(user_id) WHERE state='running';
CREATE TRIGGER reserve_transcription AFTER INSERT ON transcription_jobs
BEGIN
  INSERT INTO credit_entries(scope,account_id,reference,kind,delta,created_at)
  VALUES(NEW.payer,CASE NEW.payer WHEN 'drive' THEN NEW.choir_id ELSE NEW.user_id END,
    NEW.id,'reserve',-NEW.pages,NEW.started_at);
  INSERT INTO transcription_usage(job_id,started_at,model,effort,pages,source,outcome)
  VALUES(NEW.id,NEW.started_at,NEW.model,NEW.effort,NEW.pages,
    CASE WHEN NEW.score_id IS NULL THEN 'upload' ELSE 'drive' END,'running');
END;
CREATE TRIGGER settle_transcription AFTER UPDATE OF state ON transcription_jobs
WHEN OLD.state='running' AND NEW.state<>'running'
BEGIN
  INSERT INTO credit_entries(scope,account_id,reference,kind,delta,created_at)
    SELECT scope,account_id,reference,'release',-delta,CAST(unixepoch('subsec')*1000 AS INTEGER) FROM credit_entries
    WHERE NEW.state<>'ready' AND scope=NEW.payer
      AND account_id=CASE NEW.payer WHEN 'drive' THEN NEW.choir_id ELSE NEW.user_id END
      AND reference=NEW.id AND kind='reserve';
  UPDATE transcription_usage SET ended_at=CAST(unixepoch('subsec')*1000 AS INTEGER), outcome=NEW.state WHERE job_id=NEW.id;
END;
