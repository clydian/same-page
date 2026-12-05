-- Old bests have only a rounded score and cannot prove an achievement.
ALTER TABLE rhythm_best_results ADD COLUMN rhythm_badge TEXT
  CHECK (rhythm_badge IN ('near', 'all', 'perfect'));
