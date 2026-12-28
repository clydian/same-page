ALTER TABLE drive_materials ADD COLUMN is_setlist INTEGER NOT NULL DEFAULT 0
  CHECK (is_setlist IN (0, 1) AND (is_setlist = 0 OR kind = 'folder'));
