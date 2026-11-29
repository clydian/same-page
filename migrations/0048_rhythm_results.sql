CREATE TABLE rhythm_best_results (
  choir_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  membership_id TEXT NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  voice_id TEXT NOT NULL,
  voice_name TEXT NOT NULL,
  score_hundredths INTEGER NOT NULL CHECK (typeof(score_hundredths) = 'integer' AND score_hundredths BETWEEN 0 AND 10000),
  achieved_order INTEGER NOT NULL,
  PRIMARY KEY (choir_id, question_id, version, voice_id, membership_id),
  FOREIGN KEY (choir_id, question_id, version)
    REFERENCES sight_singing_question_versions(choir_id, question_id, version) ON DELETE CASCADE
);
CREATE INDEX rhythm_best_membership_idx ON rhythm_best_results(membership_id);

-- Retain the receipt when a best entry is removed, so replaying a write cannot restore it.
CREATE TABLE rhythm_result_receipts (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  choir_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  membership_id TEXT NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  claim TEXT NOT NULL,
  UNIQUE (choir_id, question_id, id),
  FOREIGN KEY (choir_id, question_id, version)
    REFERENCES sight_singing_question_versions(choir_id, question_id, version) ON DELETE CASCADE
);
CREATE INDEX rhythm_receipt_membership_idx ON rhythm_result_receipts(membership_id);
