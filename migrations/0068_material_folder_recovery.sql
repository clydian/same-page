ALTER TABLE drive_materials ADD COLUMN archived_root TEXT;
ALTER TABLE drive_materials ADD COLUMN archive_request TEXT;
CREATE INDEX drive_materials_archive ON drive_materials(choir_id, archived_root) WHERE archived_root IS NOT NULL;
CREATE VIEW active_drive_materials AS SELECT * FROM drive_materials WHERE archived_root IS NULL;
