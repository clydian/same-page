import type { Env } from "../env";
import { PDF_UPLOAD_RECOVERY_MS } from "../../src/shared/pdf-uploads";
import { drainObjectDeletionQueue } from "../storage/object-deletion-queue";

const ABANDONED_UPLOAD_MS = 60 * 60 * 1000;
const EXPIRATION_BATCH_SIZE = 100;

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
  // Select and delete each batch in the same statement so a restore or PDF
  // publication cannot change eligibility between selection and deletion.
  const expiredScores = await env.DB.prepare(
    `DELETE FROM scores WHERE id IN (
       SELECT id FROM scores
       WHERE purged_at IS NULL AND trashed_at IS NOT NULL AND trash_expires_at <= ?
       ORDER BY trash_expires_at LIMIT ?
     )`,
  )
    .bind(now, EXPIRATION_BATCH_SIZE)
    .run();

  const expiredVersions = await env.DB.prepare(
    `DELETE FROM score_versions WHERE id IN (
       SELECT versions.id
       FROM score_versions AS versions
       JOIN scores ON scores.id = versions.score_id
       WHERE versions.purged_at IS NULL AND versions.id <> COALESCE(scores.current_version_id, '')
         AND (
           versions.candidate_expires_at <= ?1
           OR (versions.state = 'ready' AND versions.retention_expires_at <= ?1
               AND (scores.trashed_at IS NULL OR scores.trash_expires_at <= ?1))
           OR (versions.state = 'pending' AND versions.created_at <= ?2)
         )
       LIMIT ?3
     ) RETURNING 1 AS removed`,
  )
    .bind(now, now - ABANDONED_UPLOAD_MS, EXPIRATION_BATCH_SIZE)
    .all();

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

  await drainObjectDeletionQueue(env.DB, env.SCORES_BUCKET);

  // Keep the version count to the deleted rows; D1 changes also includes trigger writes.
  return expiredScores.meta.changes + expiredVersions.results.length + attachmentCleanup.reduce((total, result) => total + result.meta.changes, 0);
}
