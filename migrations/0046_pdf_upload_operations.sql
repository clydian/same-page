CREATE TABLE pdf_upload_operations (
  id TEXT PRIMARY KEY,
  choir_id TEXT NOT NULL REFERENCES choirs(id) ON DELETE CASCADE,
  membership_id TEXT NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  target_score_id TEXT NOT NULL,
  version_id TEXT NOT NULL UNIQUE,
  fingerprint TEXT NOT NULL,
  response TEXT,
  publication TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX pdf_upload_operations_created_idx ON pdf_upload_operations(created_at);
