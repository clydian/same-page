-- Retain only a receipt on deletion so a delayed publish cannot resurrect it.
CREATE TABLE IF NOT EXISTS drive_announcements (
  choir_id TEXT NOT NULL REFERENCES choirs(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  author TEXT NOT NULL,
  editor TEXT NOT NULL,
  published INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  title TEXT,
  body TEXT,
  PRIMARY KEY (choir_id, id)
);
CREATE INDEX IF NOT EXISTS announcements_latest ON drive_announcements(choir_id, published DESC, id DESC) WHERE title IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS announcements_revision ON drive_announcements(choir_id, revision);
