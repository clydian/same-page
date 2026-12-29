-- Keep strict legacy permission arrays readable by installed clients.
ALTER TABLE memberships ADD COLUMN manage_exercises INTEGER NOT NULL DEFAULT 0 CHECK (manage_exercises IN (0,1));
ALTER TABLE memberships ADD COLUMN grant_exercises INTEGER NOT NULL DEFAULT 0 CHECK (grant_exercises IN (0,1));
ALTER TABLE memberships ADD COLUMN arrange_setlists INTEGER NOT NULL DEFAULT 0 CHECK (arrange_setlists IN (0,1));
ALTER TABLE memberships ADD COLUMN grant_setlists INTEGER NOT NULL DEFAULT 0 CHECK (grant_setlists IN (0,1));

ALTER TABLE memberships ADD COLUMN rehearsal_revision INTEGER NOT NULL DEFAULT 0;

-- Copy explicit rights only, never ownership. File rights retain their individual actions.
UPDATE memberships SET
  manage_exercises = EXISTS (SELECT 1 FROM json_each(permissions, '$.operations') WHERE value = 'editDriveInfo'),
  grant_exercises = EXISTS (SELECT 1 FROM json_each(management_scope, '$.operations') WHERE value = 'editDriveInfo')
WHERE status = 'active' AND (
  EXISTS (SELECT 1 FROM json_each(permissions, '$.operations') WHERE value = 'editDriveInfo') OR
  EXISTS (SELECT 1 FROM json_each(management_scope, '$.operations') WHERE value = 'editDriveInfo')
);

CREATE TRIGGER removed_rehearsal_permissions AFTER UPDATE OF status ON memberships
WHEN NEW.status <> 'active'
BEGIN
  UPDATE memberships SET manage_exercises=0, grant_exercises=0, arrange_setlists=0, grant_setlists=0 WHERE id=NEW.id;
END;

-- The previous Worker may still be serving writes after migrations. Mirror
-- its compound grants/revocations until a new editor writes on this drive.
-- After that an old writer cannot see the full delegation graph. Abort its
-- entire transaction (including the audit row), never just ignore the UPDATE.
-- The deployed PUT always lists both credit columns, even for pre-credit
-- clients. UPDATE OF matches the statement, not whether a value changed.
-- The layer cleanup trigger also rewrites both JSON sets but never these
-- columns. It must neither be blocked nor recopy a revoked exercise grant.
CREATE TRIGGER legacy_rehearsal_permissions AFTER UPDATE OF spend_credits, grant_credits ON memberships
WHEN NEW.status = 'active' AND NEW.rehearsal_revision = OLD.rehearsal_revision
BEGIN
  SELECT RAISE(ABORT, 'permission_writer_outdated') WHERE EXISTS (
    SELECT 1 FROM memberships WHERE choir_id = NEW.choir_id AND rehearsal_revision > 0
  );
  UPDATE memberships SET
    manage_exercises = EXISTS (SELECT 1 FROM json_each(NEW.permissions, '$.operations') WHERE value = 'editDriveInfo'),
    grant_exercises = EXISTS (SELECT 1 FROM json_each(NEW.management_scope, '$.operations') WHERE value = 'editDriveInfo')
  WHERE id = NEW.id;
END;

-- A rolled-back Worker does not know that a rehearsal trustee is protected.
-- Account deletion uses its own lifecycle trigger and must still clear grants.
CREATE TRIGGER protect_rehearsal_trustee BEFORE UPDATE OF status ON memberships
WHEN OLD.status = 'active' AND NEW.status = 'removed' AND NEW.removed_for_deletion_id IS NULL
  AND (OLD.grant_exercises OR OLD.grant_setlists) AND OLD.rehearsal_revision > 0
  AND NEW.rehearsal_revision = OLD.rehearsal_revision
BEGIN
  SELECT RAISE(ABORT, 'permission_writer_outdated');
END;

-- Legacy Workers check editDriveInfo in the final SQL for both operations.
-- Keep that predicate at the intersection, even on rollback. New Workers
-- check renameDrive for renames and manage_exercises for official questions.
DROP VIEW membership_capabilities;
CREATE VIEW membership_capabilities AS SELECT m.*, c.owner_membership_id = m.id AS is_owner,
 (c.owner_membership_id = m.id OR EXISTS (SELECT 1 FROM json_each(m.permissions, '$.operations') WHERE value = 'uploadFiles')) AS uploadFiles,
 (c.owner_membership_id = m.id OR EXISTS (SELECT 1 FROM json_each(m.permissions, '$.operations') WHERE value = 'modifyFiles')) AS modifyFiles,
 (c.owner_membership_id = m.id OR EXISTS (SELECT 1 FROM json_each(m.permissions, '$.operations') WHERE value = 'trashFiles')) AS trashFiles,
 (c.owner_membership_id = m.id OR EXISTS (SELECT 1 FROM json_each(m.permissions, '$.operations') WHERE value = 'manageInvites')) AS manageInvites,
 (c.owner_membership_id = m.id OR EXISTS (SELECT 1 FROM json_each(m.permissions, '$.operations') WHERE value = 'removeMembers')) AS removeMembers,
 (c.owner_membership_id = m.id OR EXISTS (SELECT 1 FROM json_each(m.permissions, '$.operations') WHERE value = 'configureLayers')) AS configureLayers,
 (c.owner_membership_id = m.id OR EXISTS (SELECT 1 FROM json_each(m.permissions, '$.operations') WHERE value = 'editDriveInfo')) AS renameDrive,
 (c.owner_membership_id = m.id OR (m.manage_exercises AND EXISTS (SELECT 1 FROM json_each(m.permissions, '$.operations') WHERE value = 'editDriveInfo'))) AS editDriveInfo
 FROM memberships m JOIN choirs c ON c.id = m.choir_id WHERE c.purged_at IS NULL AND m.status = 'active' AND NOT EXISTS (SELECT 1 FROM user_lifecycle WHERE user_id = m.user_id);
