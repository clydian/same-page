-- Keep strict legacy permission arrays readable by installed clients.
ALTER TABLE memberships ADD COLUMN manage_exercises INTEGER NOT NULL DEFAULT 0 CHECK (manage_exercises IN (0,1));
ALTER TABLE memberships ADD COLUMN grant_exercises INTEGER NOT NULL DEFAULT 0 CHECK (grant_exercises IN (0,1));
ALTER TABLE memberships ADD COLUMN arrange_setlists INTEGER NOT NULL DEFAULT 0 CHECK (arrange_setlists IN (0,1));
ALTER TABLE memberships ADD COLUMN grant_setlists INTEGER NOT NULL DEFAULT 0 CHECK (grant_setlists IN (0,1));

-- Copy explicit rights only, never ownership. File rights retain their individual actions.
UPDATE memberships SET
  manage_exercises = EXISTS (SELECT 1 FROM json_each(permissions, '$.operations') WHERE value = 'editDriveInfo'),
  grant_exercises = EXISTS (SELECT 1 FROM json_each(management_scope, '$.operations') WHERE value = 'editDriveInfo'),
  lifecycle_revision = lifecycle_revision + 1
WHERE status = 'active' AND (
  EXISTS (SELECT 1 FROM json_each(permissions, '$.operations') WHERE value = 'editDriveInfo') OR
  EXISTS (SELECT 1 FROM json_each(management_scope, '$.operations') WHERE value = 'editDriveInfo')
);

CREATE TRIGGER removed_rehearsal_permissions AFTER UPDATE OF status ON memberships
WHEN NEW.status <> 'active'
BEGIN
  UPDATE memberships SET manage_exercises=0, grant_exercises=0, arrange_setlists=0, grant_setlists=0 WHERE id=NEW.id;
END;
