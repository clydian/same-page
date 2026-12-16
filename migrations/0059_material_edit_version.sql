-- During the stable/beta transition, a versioned edit permanently opts this
-- entry out of legacy PATCH requests that cannot identify their base version.
ALTER TABLE drive_materials ADD COLUMN edit_version_required INTEGER NOT NULL DEFAULT 0
  CHECK (edit_version_required IN (0, 1));
