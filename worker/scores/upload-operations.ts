import type { Context } from "hono";
import { PDF_UPLOAD_RECOVERY_MS, pdfUploadIdSchema } from "../../src/shared/pdf-uploads";
import type { AppEnvironment } from "../env";

export interface PdfUploadOperation {
  id: string;
  choirId: string;
  membershipId: string;
  scoreId: string;
  fingerprint: string;
}

export function reservePdfUpload(db: D1Database, operation: PdfUploadOperation, versionId: string, now: number) {
  return db.prepare(`INSERT INTO pdf_upload_operations
    (id, choir_id, membership_id, target_score_id, version_id, fingerprint, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(operation.id, operation.choirId, operation.membershipId, operation.scoreId, versionId, operation.fingerprint, now);
}

export function completePdfUpload(db: D1Database, versionId: string, body: object) {
  return db.prepare(`UPDATE pdf_upload_operations SET response = ? WHERE version_id = ?
    AND EXISTS (SELECT 1 FROM score_versions v JOIN scores s ON s.id = v.score_id
      WHERE v.id = ? AND v.state = 'ready' AND (target_score_id <> '' OR s.current_version_id = v.id))`)
    .bind(JSON.stringify(body), versionId, versionId);
}

export async function readPdfUpload(context: Context<AppEnvironment>, membershipId: string, scoreId: string) {
  const id = pdfUploadIdSchema.safeParse(context.req.param("uploadId"));
  context.header("Cache-Control", "private, no-store");
  if (!id.success) return context.json({ error: "invalid_upload" }, 400);
  return pdfUploadResponse(context, { id: id.data, choirId: context.req.param("choirId")!, membershipId, scoreId })
    .then(response => response ?? context.json({ error: "pdf_upload_not_found" }, 404));
}

// Incomplete receipts only exist while their reservation still exists. A
// completed receipt survives a later trash, rename, or replacement.
export async function pdfUploadResponse(context: Context<AppEnvironment>, scope: Omit<PdfUploadOperation, "fingerprint"> & { fingerprint?: string }) {
  const row = await context.env.DB.prepare(`SELECT o.response, o.fingerprint, o.publication, o.created_at,
    v.id AS liveVersion, v.candidate_expires_at AS candidateExpiresAt, v.purged_at AS purgedAt,
    v.base_revision AS baseRevision, s.version_revision AS currentRevision
    FROM pdf_upload_operations o LEFT JOIN score_versions v ON v.id = o.version_id
    LEFT JOIN scores s ON s.id = o.target_score_id AND s.trashed_at IS NULL
    WHERE o.id = ? AND o.choir_id = ? AND o.membership_id = ? AND o.target_score_id = ?`)
    .bind(scope.id, scope.choirId, scope.membershipId, scope.scoreId)
    .first<{ response: string | null; fingerprint: string; publication: string | null; created_at: number;
      liveVersion: string | null; candidateExpiresAt: number | null; purgedAt: number | null;
      baseRevision: number | null; currentRevision: number | null }>();
  if (!row) return null;
  if (scope.fingerprint !== undefined && scope.fingerprint !== row.fingerprint) {
    return context.json({ error: "version_conflict" }, 409);
  }
  const now = Date.now();
  if (row.created_at + PDF_UPLOAD_RECOVERY_MS <= now ||
      (scope.scoreId && row.response && !row.publication &&
        (!row.liveVersion || row.purgedAt !== null || (row.candidateExpiresAt !== null && row.candidateExpiresAt <= now)))) {
    return context.json({ error: "pdf_upload_expired" }, 410);
  }
  if (!row.response) return context.json({ error: "pdf_upload_pending" }, 202);
  if (scope.scoreId && !row.publication && row.baseRevision !== row.currentRevision) {
    return context.json({ error: "version_conflict" }, 409);
  }
  return context.json({ ...JSON.parse(row.response), ...(row.publication ? { published: true } : {}) }, 200);
}
