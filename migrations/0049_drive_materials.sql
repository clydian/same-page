CREATE TABLE drive_materials (
  choir_id TEXT NOT NULL REFERENCES choirs(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  parent_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('folder', 'file', 'text', 'link', 'score')),
  name TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  score_id TEXT,
  body_text TEXT,
  url TEXT,
  object_key TEXT UNIQUE,
  size_bytes INTEGER NOT NULL DEFAULT 0 CHECK (size_bytes BETWEEN 0 AND 20971520),
  ready INTEGER NOT NULL DEFAULT 1 CHECK (ready IN (0, 1)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (choir_id, id),
  FOREIGN KEY (choir_id, parent_id) REFERENCES drive_materials(choir_id, id),
  CHECK ((kind = 'score') = (score_id IS NOT NULL)),
  CHECK ((kind = 'text') = (body_text IS NOT NULL)),
  CHECK ((kind = 'link') = (url IS NOT NULL)),
  CHECK ((kind = 'file') = (object_key IS NOT NULL AND size_bytes > 0)),
  CHECK (ready = 1 OR kind = 'file')
);
CREATE INDEX drive_materials_directory_idx ON drive_materials(choir_id, parent_id, position, id);
CREATE INDEX drive_materials_pending_idx ON drive_materials(updated_at) WHERE ready = 0;

DROP VIEW free_file_storage_usage;
CREATE VIEW free_file_storage_usage AS SELECT
  (SELECT COALESCE(sum(v.size_bytes), 0) FROM score_versions v JOIN choirs c ON c.id = v.choir_id WHERE c.plan = 'free') +
  (SELECT COALESCE(sum(f.size_bytes), 0) FROM score_attachment_files f JOIN choirs c ON c.id = f.choir_id WHERE c.plan = 'free') +
  (SELECT COALESCE(sum(s.size_bytes), 0) FROM sight_singing_score_snapshots s JOIN choirs c ON c.id = s.choir_id WHERE c.plan = 'free') +
  (SELECT COALESCE(sum(m.size_bytes), 0) FROM drive_materials m JOIN choirs c ON c.id = m.choir_id WHERE c.plan = 'free' AND m.kind = 'file') +
  (SELECT COALESCE(sum(d.platform_bytes), 0) FROM score_object_deletions d
    WHERE NOT EXISTS (SELECT 1 FROM score_versions WHERE object_key = d.object_key)
      AND NOT EXISTS (SELECT 1 FROM score_attachment_files WHERE object_key = d.object_key)
      AND NOT EXISTS (SELECT 1 FROM sight_singing_score_snapshots WHERE object_key = d.object_key)
      AND NOT EXISTS (SELECT 1 FROM drive_materials WHERE object_key = d.object_key)) AS bytes;

CREATE TRIGGER drive_materials_reserve AFTER INSERT ON drive_materials WHEN NEW.kind = 'file'
BEGIN
  SELECT RAISE(ABORT, 'platform_storage_limit_reached') WHERE
    EXISTS (SELECT 1 FROM choirs WHERE id = NEW.choir_id AND plan = 'free') AND
    (SELECT bytes FROM free_file_storage_usage) > (SELECT retained_pdf_limit_bytes FROM drive_platform_limits WHERE id = 1);
  UPDATE choirs SET storage_used_bytes = storage_used_bytes + NEW.size_bytes WHERE id = NEW.choir_id;
END;

CREATE TRIGGER drive_materials_release AFTER DELETE ON drive_materials WHEN OLD.kind = 'file'
BEGIN
  UPDATE choirs SET storage_used_bytes = MAX(0, storage_used_bytes - OLD.size_bytes) WHERE id = OLD.choir_id;
  INSERT INTO score_object_deletions(id, object_key, platform_bytes)
  VALUES (OLD.object_key, OLD.object_key, CASE WHEN EXISTS (SELECT 1 FROM choirs WHERE id = OLD.choir_id AND plan = 'free') THEN OLD.size_bytes ELSE 0 END)
  ON CONFLICT(object_key) DO UPDATE SET platform_bytes = MAX(platform_bytes, excluded.platform_bytes);
END;

CREATE TRIGGER drive_materials_drive_cleanup BEFORE DELETE ON choirs WHEN OLD.plan = 'free'
BEGIN
  INSERT INTO score_object_deletions(id, object_key, platform_bytes)
  SELECT object_key, object_key, size_bytes FROM drive_materials WHERE choir_id = OLD.id AND kind = 'file'
  ON CONFLICT(object_key) DO UPDATE SET platform_bytes = MAX(platform_bytes, excluded.platform_bytes);
END;
