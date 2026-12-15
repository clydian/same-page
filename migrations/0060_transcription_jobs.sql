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
  CHECK ((score_id IS NULL) = (version_id IS NULL)),
  CHECK ((state = 'ready') = (musicxml IS NOT NULL))
);
CREATE INDEX transcription_jobs_expiry ON transcription_jobs(expires_at);
