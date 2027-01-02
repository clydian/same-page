-- Keep both flags out of the strict operation arrays used by installed clients.
ALTER TABLE memberships ADD COLUMN manage_announcements INTEGER NOT NULL DEFAULT 0 CHECK (manage_announcements IN (0,1));
ALTER TABLE memberships ADD COLUMN grant_announcements INTEGER NOT NULL DEFAULT 0 CHECK (grant_announcements IN (0,1));

CREATE TRIGGER clear_announcement_permissions AFTER UPDATE OF status ON memberships
WHEN NEW.status <> 'active' AND (NEW.manage_announcements OR NEW.grant_announcements)
BEGIN
  UPDATE memberships SET manage_announcements=0, grant_announcements=0 WHERE id=NEW.id;
END;

-- A rolled-back Worker advances by at most two and cannot recognize this trustee.
CREATE TRIGGER protect_announcement_trustee BEFORE UPDATE OF status, spend_credits ON memberships
WHEN OLD.status='active' AND OLD.grant_announcements AND NEW.removed_for_deletion_id IS NULL
  AND NEW.rehearsal_revision < OLD.rehearsal_revision + 3
BEGIN
  SELECT RAISE(ABORT,'permission_writer_outdated');
END;
