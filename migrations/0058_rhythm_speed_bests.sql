-- Keep the original 1× table writable by older Workers during rollout.
CREATE TABLE rhythm_speed_best_results (
  choir_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  membership_id TEXT NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  voice_id TEXT NOT NULL,
  voice_name TEXT NOT NULL,
  score_hundredths INTEGER NOT NULL CHECK (typeof(score_hundredths) = 'integer' AND score_hundredths BETWEEN 0 AND 10000),
  rhythm_badge TEXT CHECK (rhythm_badge IN ('near', 'all', 'perfect')),
  achieved_order INTEGER NOT NULL,
  speed REAL NOT NULL CHECK (speed IN (0.5, 0.75, 1.25, 1.5)),
  PRIMARY KEY (choir_id, question_id, version, voice_id, membership_id, speed),
  FOREIGN KEY (choir_id, question_id, version)
    REFERENCES sight_singing_question_versions(choir_id, question_id, version) ON DELETE CASCADE
);
CREATE INDEX rhythm_speed_best_membership_idx ON rhythm_speed_best_results(membership_id);

CREATE VIEW rhythm_rankable_results AS
SELECT choir_id, question_id, version, membership_id, id, voice_id, voice_name, score_hundredths, rhythm_badge, achieved_order, 1 AS speed
FROM rhythm_best_results
UNION ALL
SELECT choir_id, question_id, version, membership_id, id, voice_id, voice_name, score_hundredths, rhythm_badge, achieved_order, speed
FROM rhythm_speed_best_results;
