import type { Env } from "../env";
import { PDF_UPLOAD_RECOVERY_MS } from "../../src/shared/pdf-uploads";

const ABANDONED_UPLOAD_MS = 60 * 60 * 1000;

interface CleanupCandidate {
  id: string;
  score_id: string;
  object_key: string;
  state: "pending" | "ready";
}

export async function cleanupScoreStorage(
  env: Env,
  now = Date.now(),
): Promise<number> {
  const retentionCutoff = now - 30 * 24 * 60 * 60_000;
  await env.DB.prepare("DELETE FROM choirs WHERE purged_at IS NOT NULL AND purged_at <= ?").bind(retentionCutoff).run();
  await env.DB.prepare("DELETE FROM scores WHERE purged_at IS NOT NULL AND purged_at <= ?").bind(retentionCutoff).run();
  await env.DB.prepare("DELETE FROM score_versions WHERE purged_at IS NOT NULL AND purged_at <= ?").bind(retentionCutoff).run();
  const attachmentCleanup = await env.DB.batch([
    env.DB.prepare("DELETE FROM score_attachments WHERE purged_at IS NOT NULL AND purged_at <= ?").bind(retentionCutoff),
    env.DB.prepare("DELETE FROM score_attachments WHERE purged_at IS NULL AND trashed_at IS NOT NULL AND trash_expires_at <= ?").bind(now),
    env.DB.prepare(`DELETE FROM score_attachment_files WHERE state = 'pending' AND created_at <= ?
      AND NOT EXISTS (SELECT 1 FROM score_attachments WHERE current_file_id = score_attachment_files.id)`).bind(now - ABANDONED_UPLOAD_MS),
    env.DB.prepare(`DELETE FROM score_attachment_files WHERE state = 'ready' AND created_at <= ?
      AND NOT EXISTS (SELECT 1 FROM score_attachments WHERE current_file_id = score_attachment_files.id)`).bind(now - ABANDONED_UPLOAD_MS),
    env.DB.prepare(`DELETE FROM score_attachments WHERE kind <> 'link' AND current_file_id IS NULL AND created_at <= ?
      AND NOT EXISTS (SELECT 1 FROM score_attachment_files WHERE attachment_id = score_attachments.id)`).bind(now - ABANDONED_UPLOAD_MS),
    env.DB.prepare(`DELETE FROM sight_singing_score_snapshots WHERE created_at <= ? AND NOT EXISTS (
      SELECT 1 FROM sight_singing_question_versions v WHERE v.choir_id = sight_singing_score_snapshots.choir_id AND v.snapshot_id = sight_singing_score_snapshots.id
    )`).bind(now - ABANDONED_UPLOAD_MS),
  ]);
  const expiredScores = await env.DB.prepare(
    `SELECT id FROM scores
     WHERE purged_at IS NULL AND trashed_at IS NOT NULL AND trash_expires_at <= ?
     ORDER BY trash_expires_at
     LIMIT 100`,
  )
    .bind(now)
    .all<{ id: string }>();
  let removedScores = 0;
  for (const score of expiredScores.results) {
    const deletion = await env.DB.prepare(
      "DELETE FROM scores WHERE purged_at IS NULL AND id = ? AND trashed_at IS NOT NULL AND trash_expires_at <= ?",
    )
      .bind(score.id, now)
      .run();
    removedScores += deletion.meta.changes;
  }

  const result = await env.DB.prepare(
    `SELECT versions.id, versions.score_id, versions.object_key, versions.state
     FROM score_versions AS versions
     INNER JOIN scores ON scores.id = versions.score_id
     WHERE versions.purged_at IS NULL AND versions.id <> COALESCE(scores.current_version_id, '')
       AND (
         (versions.candidate_expires_at IS NOT NULL AND versions.candidate_expires_at <= ?)
         OR
         (versions.state = 'ready' AND versions.retention_expires_at IS NOT NULL
          AND versions.retention_expires_at <= ?
          AND (scores.trashed_at IS NULL OR scores.trash_expires_at <= ?))
         OR
         (versions.state = 'pending' AND versions.created_at <= ?)
       )
     LIMIT 100`,
  )
    .bind(now, now, now, now - ABANDONED_UPLOAD_MS)
    .all<CleanupCandidate>();

  let removed = 0;
  for (const candidate of result.results) {
    const deletion = await env.DB.prepare(
      `DELETE FROM score_versions
       WHERE purged_at IS NULL AND id = ?
         AND id <> COALESCE(
           (SELECT current_version_id FROM scores WHERE id = ?),
           ''
         )
         AND (
           (candidate_expires_at IS NOT NULL AND candidate_expires_at <= ?)
           OR (state = 'pending' AND created_at <= ?)
           OR (state = 'ready' AND retention_expires_at <= ? AND EXISTS (
             SELECT 1 FROM scores WHERE id = score_versions.score_id
               AND (trashed_at IS NULL OR trash_expires_at <= ?)))
         )`,
    )
      .bind(candidate.id, candidate.score_id, now, now - ABANDONED_UPLOAD_MS, now, now)
      .run();
    if (deletion.meta.changes > 0) {
      removed += 1;
    }
  }

  await env.DB.prepare(
    `UPDATE scores
     SET replacement_lock_id = NULL, replacement_lock_expires_at = NULL
     WHERE replacement_lock_expires_at IS NOT NULL
       AND replacement_lock_expires_at <= ?`,
  )
    .bind(now)
    .run();

  await env.DB.prepare(
    `DELETE FROM scores
     WHERE current_version_id IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM score_versions WHERE score_versions.score_id = scores.id
       )`,
  ).run();

  await env.DB.prepare(`DELETE FROM pdf_upload_operations WHERE created_at <= ?
    OR (response IS NULL AND NOT EXISTS (SELECT 1 FROM score_versions v WHERE v.id = pdf_upload_operations.version_id))`)
    .bind(now - PDF_UPLOAD_RECOVERY_MS).run();

  const queued = await env.DB.prepare(
    "SELECT id, object_key FROM score_object_deletions ORDER BY created_at LIMIT 100",
  ).all<{ id: string; object_key: string }>();
  for (const item of queued.results) {
    const referenced = await env.DB.prepare(`SELECT object_key FROM score_versions WHERE object_key = ?1
      UNION ALL SELECT object_key FROM score_attachment_files WHERE object_key = ?1
      UNION ALL SELECT object_key FROM sight_singing_score_snapshots WHERE object_key = ?1
      UNION ALL SELECT object_key FROM drive_materials WHERE object_key = ?1 LIMIT 1`).bind(item.object_key).first();
    if (!referenced) await env.SCORES_BUCKET.delete(item.object_key);
    await env.DB.prepare("DELETE FROM score_object_deletions WHERE id = ?")
      .bind(item.id)
      .run();
  }

  return removedScores + removed + attachmentCleanup.reduce((total, result) => total + result.meta.changes, 0);
}
