import { scoreFileNameKey, type ScoreSummary } from "../../src/shared/scores";
import { createSharedLayerInstances } from "../annotations/shared-layer-instances";
import type { Env } from "../env";
import { completePdfUpload, reservePdfUpload, type PdfUploadOperation } from "./upload-operations";

export const PDF_CANDIDATE_LIFETIME_MS = 24 * 60 * 60 * 1000;

export class StorageQuotaError extends Error {
  constructor() {
    super("Storage quota exceeded");
  }
}

export class ConcurrentReplacementError extends Error {
  constructor() {
    super("Another PDF replacement is in progress");
  }
}

export class FilenameConflictError extends Error {
  constructor() {
    super("An active score already uses this file name");
  }
}

export function isFilenameConflictError(error: unknown) {
  return (
    error instanceof Error &&
    (error.message.includes("scores_active_filename_uidx") ||
      error.message.includes("scores.choir_id, scores.file_name_key"))
  );
}

interface InspectedPdf {
  data: ArrayBuffer;
  sizeBytes: number;
  pageCount: number;
  sha256: string;
}

interface PdfUpload {
  env: Env;
  choirId: string;
  membershipId: string;
  pdf: InspectedPdf;
  operation?: PdfUploadOperation;
}

type NewScore = PdfUpload & { kind: "create"; fileName: string };
type Replacement = PdfUpload & {
  kind: "candidate";
  scoreId: string;
  currentVersionId: string;
  expectedRevision: number;
};

export function storeScoreVersion(upload: NewScore): Promise<{ score: ScoreSummary }>;
export function storeScoreVersion(upload: Replacement): Promise<{ version: ScoreSummary["currentVersion"] }>;
export async function storeScoreVersion(upload: NewScore | Replacement) {
  const { env, choirId, membershipId, pdf, operation } = upload;
  const db = env.DB;
  const creating = upload.kind === "create";
  const scoreId = creating ? crypto.randomUUID() : upload.scoreId;
  const versionId = crypto.randomUUID();
  const objectKey = scoreObjectKey(choirId, scoreId, versionId);
  const now = Date.now();
  const versionNumber = creating ? 1 : await lockReplacement(upload, versionId, now);

  let reserved = false;
  try {
    await db.batch([
      ...(operation ? [reservePdfUpload(db, operation, versionId, now)] : []),
      reserveStorage(db, choirId, pdf.sizeBytes),
      ...(creating ? [
        db.prepare(`INSERT INTO scores
          (id, choir_id, file_name, file_name_key, current_version_id, created_at, updated_at)
          VALUES (?, ?, ?, ?, NULL, ?, ?)`)
          .bind(scoreId, choirId, upload.fileName, scoreFileNameKey(upload.fileName), now, now),
      ] : []),
      db.prepare(`INSERT INTO score_versions
        (id, choir_id, score_id, version_number, object_key, size_bytes,
         sha256, page_count, state, uploaded_by_membership_id, created_at,
         candidate_expires_at, base_revision)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`)
        .bind(versionId, choirId, scoreId, versionNumber, objectKey, pdf.sizeBytes,
          pdf.sha256, pdf.pageCount, membershipId, now,
          creating ? null : now + PDF_CANDIDATE_LIFETIME_MS, creating ? null : upload.expectedRevision),
      ...(creating ? [createSharedLayerInstances(db, { choirId, scoreId, membershipId })] : []),
    ]);
    reserved = true;

    const object = await putPdf(env.SCORES_BUCKET, objectKey, pdf);
    const readyAt = Date.now();
    const version = versionSummary(versionId, versionNumber, pdf, object.httpEtag, now);
    const result = creating
      ? { score: { id: scoreId, choirId, fileName: upload.fileName, currentVersion: version, updatedAt: readyAt } }
      : { version };
    const finalize = creating ? [
      db.prepare(`UPDATE score_versions SET state = 'ready', etag = ?, ready_at = ?
        WHERE id = ? AND state = 'pending'`).bind(object.httpEtag, readyAt, versionId),
      db.prepare(`UPDATE scores SET current_version_id = ?, updated_at = ?
        WHERE id = ? AND EXISTS (SELECT 1 FROM score_versions WHERE id = ? AND state = 'ready')`)
        .bind(versionId, readyAt, scoreId, versionId),
    ] : [
      db.prepare(`UPDATE score_versions SET state = 'ready', etag = ?, ready_at = ?
        WHERE id = ? AND state = 'pending' AND candidate_expires_at > ?
          AND EXISTS (SELECT 1 FROM scores WHERE id = ? AND trashed_at IS NULL
            AND replacement_lock_id = ? AND version_revision = ?)`)
        .bind(object.httpEtag, readyAt, versionId, readyAt, scoreId, versionId, upload.expectedRevision),
    ];
    const finalized = await db.batch([
      ...finalize,
      ...(operation ? [completePdfUpload(db, versionId, result)] : []),
    ]);
    if (finalized[finalize.length - 1].meta.changes !== 1) {
      if (!creating) throw new ConcurrentReplacementError();
      throw new Error("PDF version finalization lost its reservation");
    }
    return result;
  } catch (error) {
    if (!reserved) throw classifyReservationError(error);
    await releasePendingVersion(env, { scoreId, versionId, objectKey, removeScore: creating });
    throw error;
  } finally {
    if (!creating) await releaseReplacementLock(db, scoreId, versionId);
  }
}

async function lockReplacement(options: Replacement, versionId: string, now: number) {
  const lock = await options.env.DB.prepare(
    `UPDATE scores
     SET replacement_lock_id = ?, replacement_lock_expires_at = ?,
         last_version_number = last_version_number + 1
     WHERE id = ?
       AND choir_id = ?
       AND current_version_id = ? AND version_revision = ? AND trashed_at IS NULL
       AND EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND modifyFiles = 1)
       AND (replacement_lock_id IS NULL OR replacement_lock_expires_at <= ?)
       AND (? IS NULL OR NOT EXISTS (SELECT 1 FROM pdf_upload_operations WHERE id = ?))
     RETURNING last_version_number`,
  )
    .bind(
      versionId,
      now + 15 * 60 * 1000,
      options.scoreId,
      options.choirId,
      options.currentVersionId,
      options.expectedRevision,
      options.membershipId,
      now,
      options.operation?.id ?? null,
      options.operation?.id ?? null,
    )
    .first<{ last_version_number: number }>();
  if (!lock) {
    throw new ConcurrentReplacementError();
  }

  return lock.last_version_number;
}

function versionSummary(id: string, versionNumber: number, pdf: InspectedPdf, etag: string, createdAt: number) {
  return { id, versionNumber, sizeBytes: pdf.sizeBytes, sha256: pdf.sha256, etag, pageCount: pdf.pageCount, createdAt };
}

async function releaseReplacementLock(
  binding: D1Database,
  scoreId: string,
  lockId: string,
) {
  await binding
    .prepare(
      `UPDATE scores
       SET replacement_lock_id = NULL, replacement_lock_expires_at = NULL
       WHERE id = ? AND replacement_lock_id = ?`,
    )
    .bind(scoreId, lockId)
    .run()
    .catch(() => undefined);
}

function reserveStorage(binding: D1Database, choirId: string, bytes: number) {
  return binding
    .prepare(
      `UPDATE choirs
       SET storage_used_bytes = storage_used_bytes + ?
       WHERE id = ?`,
    )
    .bind(bytes, choirId);
}

async function putPdf(
  bucket: R2Bucket,
  objectKey: string,
  pdf: InspectedPdf,
) {
  const object = await bucket.put(objectKey, pdf.data, {
    httpMetadata: {
      contentType: "application/pdf",
      cacheControl: "private, max-age=0, must-revalidate",
    },
    customMetadata: { sha256: pdf.sha256 },
    sha256: pdf.sha256,
  });
  if (!object) {
    throw new Error("PDF object was not stored");
  }
  return object;
}

async function releasePendingVersion(
  env: Env,
  options: {
    scoreId: string;
    versionId: string;
    objectKey: string;
    removeScore: boolean;
  },
) {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO score_object_deletions (id, object_key)
       SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM score_versions WHERE id = ? AND state = 'ready')`,
    ).bind(crypto.randomUUID(), options.objectKey, options.versionId),
    env.DB.prepare("DELETE FROM score_versions WHERE id = ? AND state = 'pending'").bind(
      options.versionId,
    ),
    env.DB.prepare(`DELETE FROM pdf_upload_operations WHERE version_id = ? AND response IS NULL
      AND NOT EXISTS (SELECT 1 FROM score_versions WHERE id = ?)`).bind(options.versionId, options.versionId),
    ...(options.removeScore
      ? [
          env.DB.prepare(
            "DELETE FROM scores WHERE id = ? AND current_version_id IS NULL",
          ).bind(options.scoreId),
        ]
      : []),
  ]).catch(() => undefined);
}

function scoreObjectKey(choirId: string, scoreId: string, versionId: string) {
  return `choirs/${choirId}/scores/${scoreId}/versions/${versionId}.pdf`;
}

function classifyReservationError(error: unknown): Error {
  if (
    error instanceof Error &&
    error.message.includes("choir_storage_quota_exceeded")
  ) {
    return new StorageQuotaError();
  }
  if (isFilenameConflictError(error)) {
    return new FilenameConflictError();
  }
  return error instanceof Error ? error : new Error("Storage reservation failed");
}
