DROP TRIGGER choirs_storage_quota_guard;
CREATE TRIGGER choirs_storage_quota_guard
BEFORE UPDATE OF storage_used_bytes ON choirs
WHEN NEW.storage_used_bytes > OLD.storage_used_bytes
  AND NEW.storage_used_bytes > NEW.storage_limit_bytes
BEGIN
  SELECT RAISE(ABORT, 'choir_storage_quota_exceeded');
END;

CREATE INDEX score_versions_drive_usage_idx
  ON score_versions(choir_id, size_bytes) WHERE purged_at IS NULL;
CREATE INDEX score_attachment_files_drive_usage_idx
  ON score_attachment_files(choir_id, size_bytes) WHERE purged_at IS NULL;
