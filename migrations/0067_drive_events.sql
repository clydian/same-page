-- Kept outside the strict operation arrays read by installed clients.
CREATE TABLE IF NOT EXISTS event_rights (
 membership_id TEXT PRIMARY KEY REFERENCES memberships(id) ON DELETE CASCADE,
 manage_events INTEGER NOT NULL, manage_attendance INTEGER NOT NULL,
 grant_events INTEGER NOT NULL, grant_attendance INTEGER NOT NULL
);
-- Older workers can neither recognize nor protect an event trustee. New writers
-- advance the rehearsal writer fence by two, older ones by zero or one.
CREATE TRIGGER IF NOT EXISTS protect_event_trustee BEFORE UPDATE OF status, spend_credits ON memberships
WHEN OLD.status='active' AND NEW.removed_for_deletion_id IS NULL
 AND NEW.rehearsal_revision < OLD.rehearsal_revision + 2
 AND EXISTS (SELECT 1 FROM event_rights WHERE membership_id=OLD.id AND (grant_events OR grant_attendance))
BEGIN
 SELECT RAISE(ABORT,'permission_writer_outdated');
END;
CREATE TABLE IF NOT EXISTS event_membership_periods (
 id INTEGER PRIMARY KEY, choir_id TEXT NOT NULL REFERENCES choirs(id) ON DELETE CASCADE,
 member TEXT NOT NULL, name TEXT NOT NULL, since INTEGER NOT NULL, until_ms INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS event_current ON event_membership_periods(member) WHERE until_ms IS NULL;
CREATE INDEX IF NOT EXISTS event_periods ON event_membership_periods(choir_id,since,until_ms);
-- No reconstruction of pre-migration membership gaps.
INSERT OR IGNORE INTO event_membership_periods(choir_id,member,name,since)
 SELECT choir_id,id,display_name,CAST(unixepoch('subsecond')*1000 AS INTEGER) FROM memberships WHERE status='active';
CREATE TRIGGER IF NOT EXISTS event_join AFTER INSERT ON memberships WHEN NEW.status='active'
BEGIN
 INSERT INTO event_membership_periods(choir_id,member,name,since)
 VALUES(NEW.choir_id,NEW.id,NEW.display_name,CAST(unixepoch('subsecond')*1000 AS INTEGER));
END;
CREATE TRIGGER IF NOT EXISTS event_leave AFTER UPDATE OF status,display_name ON memberships
WHEN OLD.status<>NEW.status OR OLD.display_name<>NEW.display_name
BEGIN
 UPDATE event_membership_periods SET until_ms=CAST(unixepoch('subsecond')*1000 AS INTEGER)
 WHERE member=OLD.id AND until_ms IS NULL;
 INSERT INTO event_membership_periods(choir_id,member,name,since)
 SELECT NEW.choir_id,NEW.id,NEW.display_name,CAST(unixepoch('subsecond')*1000 AS INTEGER) WHERE NEW.status='active';
 DELETE FROM event_rights WHERE membership_id=OLD.id AND NEW.status<>'active';
END;
CREATE TRIGGER IF NOT EXISTS event_cleanup BEFORE DELETE ON memberships
BEGIN
 UPDATE event_membership_periods SET until_ms=CAST(unixepoch('subsecond')*1000 AS INTEGER)
 WHERE member=OLD.id AND until_ms IS NULL;
 UPDATE event_membership_periods SET name='' WHERE member=OLD.id AND OLD.removed_for_deletion_id IS NOT NULL;
END;
CREATE TABLE IF NOT EXISTS drive_events (
 id TEXT PRIMARY KEY, choir_id TEXT NOT NULL REFERENCES choirs(id) ON DELETE CASCADE,
 series TEXT NOT NULL, starts INTEGER NOT NULL, details TEXT NOT NULL,
 cancelled INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS events_drive_time ON drive_events(choir_id,starts);
CREATE TABLE IF NOT EXISTS event_records (
 event_id TEXT NOT NULL REFERENCES drive_events(id) ON DELETE CASCADE, member TEXT NOT NULL,
 reply TEXT, mark TEXT, version INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(event_id,member)
);
CREATE TABLE IF NOT EXISTS event_edits (
 op TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES drive_events(id) ON DELETE CASCADE,
 actor TEXT NOT NULL, member TEXT NOT NULL, previous TEXT, mark TEXT, edited INTEGER NOT NULL
);
CREATE VIEW IF NOT EXISTS event_roster AS
 SELECT e.id AS event_id,p.member,p.name,e.choir_id FROM drive_events e JOIN event_membership_periods p
 ON e.choir_id=p.choir_id AND p.since<=e.starts AND (p.until_ms IS NULL OR p.until_ms>e.starts)
 WHERE json_type(e.details,'$.invite')='null' OR EXISTS (SELECT 1 FROM json_each(e.details,'$.invite') WHERE value=p.member);
CREATE TRIGGER IF NOT EXISTS apply_event_mark AFTER INSERT ON event_edits
BEGIN
 INSERT INTO event_records(event_id,member,mark,version) VALUES(NEW.event_id,NEW.member,NEW.mark,1)
 ON CONFLICT(event_id,member) DO UPDATE SET mark=NEW.mark,version=version+1;
END;
