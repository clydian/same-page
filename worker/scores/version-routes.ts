import { Hono } from "hono";
import { PDF_UPLOAD_RECOVERY_MS, versionPublicationRequestSchema } from "../../src/shared/scores";
import { requireOperation, memberCapabilities } from "../permissions/access";
import { resolveContextPrincipal } from "../auth/context-principal";
import type { AppEnvironment } from "../env";

export const versionRoutes = new Hono<AppEnvironment>();
const path = "/choirs/:choirId/scores/:scoreId/versions";

versionRoutes.get(path, async (context) => {
  const { choirId, scoreId } = context.req.param();
  const member = await requireOperation(context.env.DB, await resolveContextPrincipal(context), choirId, "modifyFiles");
  const score = await context.env.DB.prepare(
    `SELECT current_version_id AS currentVersionId, version_revision AS revision
     FROM scores WHERE id = ? AND choir_id = ? AND trashed_at IS NULL`,
  ).bind(scoreId, choirId).first();
  if (!score) return context.json({ error: "score_not_found" }, 404);
  const versions = await context.env.DB.prepare(
    `SELECT id, version_number AS versionNumber, size_bytes AS sizeBytes, sha256, etag,
       page_count AS pageCount, created_at AS createdAt, retention_expires_at AS retentionExpiresAt
     FROM score_versions WHERE purged_at IS NULL AND score_id = ? AND choir_id = ? AND state = 'ready'
       AND candidate_expires_at IS NULL
       AND (retention_expires_at IS NULL OR retention_expires_at > ?)
     ORDER BY version_number DESC`,
  ).bind(scoreId, choirId, Date.now()).all();
  context.header("Cache-Control", "no-store");
  const generated = await context.env.DB.prepare(`SELECT id FROM score_attachments WHERE score_id = ?
    AND source = 'generated' AND trashed_at IS NULL AND purged_at IS NULL AND current_file_id IS NOT NULL`).bind(scoreId).first();
  return context.json({ ...score, versions: versions.results, hasGeneratedXml: !!generated,
    canTrashFiles: memberCapabilities(member).operations.operations.includes("trashFiles") });
});

// Both publishing a candidate and selecting a retained version use the same CAS.
versionRoutes.post(`${path}/:versionId/publish`, async (context) => {
  const { choirId, scoreId, versionId } = context.req.param();
  const membership = await requireOperation(context.env.DB, await resolveContextPrincipal(context), choirId, "modifyFiles");
  const parsed = versionPublicationRequestSchema.safeParse(await context.req.json().catch(() => null));
  if (!parsed.success) return context.json({ error: "invalid_revision" }, 400);
  if (parsed.data.keepGeneratedXml === false) {
    await requireOperation(context.env.DB, await resolveContextPrincipal(context), choirId, "trashFiles");
  }
  const now = Date.now();
  const { uploadId, expectedRevision } = parsed.data;
  const keep = parsed.data.keepGeneratedXml !== false;
  const publication = JSON.stringify([expectedRevision, keep]);
  const db = context.env.DB;
  const receipt = () => db.prepare(`SELECT publication FROM pdf_upload_operations
    WHERE id = ? AND choir_id = ? AND membership_id = ? AND target_score_id = ?
      AND version_id = ? AND response IS NOT NULL AND created_at > ?`)
    .bind(uploadId!, choirId, membership.id, scoreId, versionId, now - PDF_UPLOAD_RECOVERY_MS)
    .first<{ publication: string | null }>();
  if (uploadId) {
    const existing = await receipt();
    if (!existing || (existing.publication && existing.publication !== publication)) {
      return context.json({ error: "version_conflict" }, 409);
    }
    if (existing.publication) return context.body(null, 204);
  }

  const update = db.prepare(
    `UPDATE scores SET current_version_id = ?, updated_at = ?,
       generated_xml_disabled = CASE WHEN ? = 1 THEN generated_xml_disabled ELSE 1 END
     WHERE id = ? AND choir_id = ? AND trashed_at IS NULL AND version_revision = ?
       AND current_version_id <> ?
       AND EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND modifyFiles = 1 AND (? = 1 OR trashFiles = 1))
       AND EXISTS (SELECT 1 FROM score_versions WHERE id = ? AND score_id = scores.id
         AND purged_at IS NULL AND state = 'ready' AND etag IS NOT NULL
         AND (retention_expires_at IS NULL OR retention_expires_at > ?)
         AND (candidate_expires_at IS NULL OR (candidate_expires_at > ? AND base_revision = ?)))
       AND (? IS NULL OR EXISTS (SELECT 1 FROM pdf_upload_operations WHERE id = ?
         AND version_id = ? AND membership_id = ? AND publication IS NULL
         AND response IS NOT NULL AND created_at > ?))`,
  ).bind(versionId, now, Number(keep), scoreId, choirId, expectedRevision, versionId,
    membership.id, Number(keep), versionId, now, now, expectedRevision, uploadId ?? null, uploadId ?? null,
    versionId, membership.id, now - PDF_UPLOAD_RECOVERY_MS);
  if (uploadId) {
    // changes() is the immediately preceding score UPDATE in this transaction.
    await db.batch([update, db.prepare(`UPDATE pdf_upload_operations SET publication = ?
      WHERE id = ? AND publication IS NULL AND changes() = 1`).bind(publication, uploadId)]);
    return (await receipt())?.publication === publication
      ? context.body(null, 204) : context.json({ error: "version_conflict" }, 409);
  }
  const result = await update.run();
  if (result.meta.changes !== 1) {
    // A retry of this exact publication is harmless; an intervening publication isn't.
    const same = await context.env.DB.prepare(
      `SELECT id FROM scores WHERE id = ? AND choir_id = ? AND trashed_at IS NULL
       AND current_version_id = ? AND version_revision = ?`,
    ).bind(scoreId, choirId, versionId, parsed.data.expectedRevision + 1).first();
    if (!same) return context.json({ error: "version_conflict" }, 409);
  }
  return context.body(null, 204);
});

versionRoutes.delete(`${path}/:versionId`, async (context) => {
  const { choirId, scoreId, versionId } = context.req.param();
  const membership = await requireOperation(context.env.DB, await resolveContextPrincipal(context), choirId, "modifyFiles");
  await context.env.DB.prepare(
    `DELETE FROM score_versions WHERE id = ? AND score_id = ? AND choir_id = ?
       AND candidate_expires_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND modifyFiles = 1)
       AND NOT EXISTS (SELECT 1 FROM scores WHERE current_version_id = score_versions.id)`,
  ).bind(versionId, scoreId, choirId, membership.id).run();
  return context.body(null, 204);
});
