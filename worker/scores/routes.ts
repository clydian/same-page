import { supportsMusicXml } from "../attachments/protocol";
import { serveStoredFile } from "./serve-file";
import { deleteCookie, getCookie } from "hono/cookie";
import { GUEST_SESSION_COOKIE } from "../security/guest-session";
import { limitDriveMutation } from "../security/drive-rate-limit";
import { readScoreLayers, readScoreAnnotations, resolveScoreExperience } from "../annotations/routes";
import { readerSyncQuerySchema } from "../../src/shared/reader-sync";
import { and, eq, isNull } from "drizzle-orm";
import { type Context, Hono } from "hono";

import {
  MAX_PDF_BYTES,
  SCORE_TRASH_RETENTION_DAYS,
  scoreFileNameKey,
  scoreFileNameSchema,
  scoreRenameRequestSchema,
} from "../../src/shared/scores";
import { pdfUploadIdSchema } from "../../src/shared/pdf-uploads";
import { requireOperation, memberCapabilities, operationPredicate } from "../permissions/access";
import { noCapabilities, effectiveCapabilities, permissionSetSchema, type Operation } from "../../src/shared/drive-permissions";
import { resolveContextChoirReadAccess } from "../auth/choir-read-access";
import {
  resolveContextPrincipal,
  resolveContextPrincipalCandidates,
} from "../auth/context-principal";
import { createDatabase } from "../db/database";
import { scores } from "../db/schema";
import type { AppEnvironment } from "../env";
import { measureServerTiming } from "../performance/server-timing";
import { pdfTrashRoutes } from "./pdf-trash-routes";
import { versionRoutes } from "./version-routes";
import { PdfValidationError, inspectPdf } from "./pdf-validation";
import {
  ConcurrentReplacementError,
  createScoreVersion,
  FilenameConflictError,
  isFilenameConflictError,
  stageScoreVersion,
  StorageQuotaError,
} from "./storage";
import { pdfUploadResponse, readPdfUpload, type PdfUploadOperation } from "./upload-operations";

// All score reads expose the same protocol-aware directory and practice facts.
function scoreAttachmentProjection(context: Context<AppEnvironment>) {
  const musicXml = supportsMusicXml(context);
  const available = "a.score_id = scores.id AND a.trashed_at IS NULL AND a.purged_at IS NULL AND (a.kind = 'link' OR a.current_file_id IS NOT NULL)";
  return `(SELECT count(*) FROM score_attachments a WHERE ${available}
    AND (${musicXml ? "1" : "a.kind <> 'musicxml'"})) AS attachment_count,
    (SELECT count(*) FROM score_attachments a WHERE ${available}
      AND a.kind = 'musicxml' AND (${musicXml ? "1" : "0"})) AS music_xml_count,
    EXISTS(SELECT 1 FROM score_attachments a WHERE ${available}
      AND a.source = 'generated' AND (${musicXml ? "1" : "0"})) AS has_generated_xml`;
}

const TRASH_RETENTION_MS = SCORE_TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const fileNameCollator = new Intl.Collator("zh-CN", {
  numeric: true,
  sensitivity: "base",
});

export const scoreRoutes = new Hono<AppEnvironment>();
scoreRoutes.route("/", versionRoutes);
scoreRoutes.route("/", pdfTrashRoutes);

scoreRoutes.get("/choirs/:choirId/bootstrap", async (context) => {
  const choirId = context.req.param("choirId");
  const candidates = await resolveContextPrincipalCandidates(context);
  const userId = candidates.user?.userId ?? "";
  const guestChoirId = candidates.guest?.choirId ?? "";
  const guestSessionVersion = candidates.guest?.guestSessionVersion ?? -1;
  const search = scoreFileNameKey(context.req.query("q")?.trim() ?? "");
  const rows = await measureServerTiming(context, "d1", () =>
    context.env.DB.prepare(
      `SELECT choirs.id AS drive_id, choirs.name AS drive_name,
              choirs.guest_admission_mode, choirs.storage_used_bytes,
              choirs.storage_limit_bytes, choirs.is_preview_entry,
              memberships.id AS membership_id,
              memberships.permissions, memberships.management_scope, choirs.owner_membership_id,
              memberships.status AS membership_status,
              CASE WHEN choirs.id = ? AND choirs.guest_session_version = ?
                THEN 1 ELSE 0 END AS guest_access,
              scores.id AS score_id, scores.choir_id, scores.file_name,
              scores.updated_at, ${scoreAttachmentProjection(context)}, versions.id AS version_id,
              versions.version_number, versions.size_bytes, versions.sha256,
              versions.etag, versions.page_count,
              versions.created_at AS version_created_at
       FROM choirs
       LEFT JOIN memberships
         ON memberships.choir_id = choirs.id
        AND memberships.user_id = ?
       LEFT JOIN scores
         ON scores.choir_id = choirs.id AND scores.trashed_at IS NULL
        AND (memberships.status = 'active' OR
             (? <> '' AND choirs.is_preview_entry = 1 AND choirs.guest_admission_mode = 'open') OR
             (choirs.id = ? AND choirs.guest_session_version = ?))
        AND instr(scores.file_name_key, ?) > 0
       LEFT JOIN score_versions AS versions
         ON versions.id = scores.current_version_id AND versions.state = 'ready'
       WHERE choirs.id = ? AND choirs.purged_at IS NULL`,
    )
      .bind(
        guestChoirId,
        guestSessionVersion,
        userId,
        userId,
        guestChoirId,
        guestSessionVersion,
        search,
        choirId,
      )
      .all<DriveBootstrapRow>());
  const drive = rows.results[0];
  if (!drive) return context.json({ error: "not_found" }, 404);
  const access = await measureServerTiming(context, "access", async () => {
    if (drive.membership_id && drive.membership_status === "active") {
      return {
        kind: "membership" as const,
        capabilities: effectiveCapabilities(drive.owner_membership_id === drive.membership_id, permissionSetSchema.parse(JSON.parse(drive.permissions!)), permissionSetSchema.parse(JSON.parse(drive.management_scope!))),
      };
    }
    if (userId && drive.is_preview_entry === 1 && drive.guest_admission_mode === "open") {
      return { kind: "preview" as const, capabilities: noCapabilities() };
    }
    if (drive.membership_status === "removed") return null;
    if (drive.guest_access === 1) {
      return { kind: "guest" as const, capabilities: noCapabilities() };
    }
    return null;
  });
  if (!access) return context.json({ error: drive.membership_status === "removed"
    ? "membership_requires_admin" : !userId && !candidates.guest ? "authentication_required" : "forbidden" }, 403);
  if (userId && access.kind !== "guest" && getCookie(context, GUEST_SESSION_COOKIE)) deleteCookie(context, GUEST_SESSION_COOKIE, { path: "/" });
  const serialized = rows.results
    .filter((row): row is DriveBootstrapScoreRow =>
      row.score_id !== null && row.version_id !== null)
    .map((row) => serializeScoreRow({
      id: row.score_id,
      choir_id: row.choir_id,
      file_name: row.file_name,
      updated_at: row.updated_at,
      attachment_count: row.attachment_count,
      music_xml_count: row.music_xml_count,
      has_generated_xml: row.has_generated_xml,
      version_id: row.version_id,
      version_number: row.version_number,
      size_bytes: row.size_bytes,
      sha256: row.sha256,
      etag: row.etag,
      page_count: row.page_count,
      version_created_at: row.version_created_at,
    }))
    .sort((left, right) => fileNameCollator.compare(left.fileName, right.fileName));

  return context.json({
    choir: {
      ...(drive.is_preview_entry === 1 ? { isPreviewEntry: true as const } : {}),
      id: drive.drive_id,
      name: drive.drive_name,
      guestAdmissionMode: drive.guest_admission_mode,
    },
    scores: serialized,
    storage: {
      usedBytes: drive.storage_used_bytes,
      limitBytes: drive.storage_limit_bytes,
    },
    permissions: {
      capabilities: access.capabilities,
      access: access.kind,
    },
  });
});

scoreRoutes.get("/choirs/:choirId/scores", async (context) => {
  const choirId = context.req.param("choirId");
  const access = await resolveChoirAccess(context, choirId);
  const search = scoreFileNameKey(context.req.query("q")?.trim() ?? "");
  const result = await measureServerTiming(context, "d1", () => context.env.DB.prepare(
    `SELECT scores.id, scores.choir_id, scores.file_name, scores.updated_at, ${scoreAttachmentProjection(context)},
            versions.id AS version_id, versions.version_number,
            versions.size_bytes, versions.sha256, versions.etag,
            versions.page_count, versions.created_at AS version_created_at
     FROM scores
     INNER JOIN score_versions AS versions
       ON versions.id = scores.current_version_id AND versions.state = 'ready'
     WHERE scores.choir_id = ? AND scores.trashed_at IS NULL
       AND instr(scores.file_name_key, ?) > 0`,
  )
    .bind(choirId, search)
    .all<ScoreRow>());
  const storage = await measureServerTiming(context, "d1", () =>
    loadStorage(context, choirId));
  const serialized = result.results
    .map(serializeScoreRow)
    .sort((left, right) => fileNameCollator.compare(left.fileName, right.fileName));

  return context.json({
    scores: serialized,
    storage,
    permissions: { capabilities: access.capabilities },
  });
});

scoreRoutes.get("/choirs/:choirId/scores/trash", async (context) => {
  const choirId = context.req.param("choirId");
  await requireAction(context, choirId, "trashFiles");
  const result = await context.env.DB.prepare(
    `SELECT scores.id, scores.choir_id, scores.file_name, scores.updated_at,
            scores.trashed_at, scores.trash_expires_at,
            versions.id AS version_id, versions.version_number,
            versions.size_bytes, versions.sha256, versions.etag,
            versions.page_count, versions.created_at AS version_created_at
     FROM scores
     INNER JOIN score_versions AS versions
       ON versions.id = scores.current_version_id AND versions.state = 'ready'
     WHERE scores.purged_at IS NULL AND scores.choir_id = ? AND scores.trashed_at IS NOT NULL AND scores.trash_expires_at > ?`,
  )
    .bind(choirId, Date.now())
    .all<TrashedScoreRow>();
  const serialized = result.results
    .map(serializeTrashedScoreRow)
    .sort((left, right) => fileNameCollator.compare(left.fileName, right.fileName));
  return context.json({ scores: serialized, storage: await loadStorage(context, choirId) });
});

scoreRoutes.get("/choirs/:choirId/scores/:scoreId/status", async (context) => {
  const choirId = context.req.param("choirId");
  const scoreId = context.req.param("scoreId");
  await resolveChoirAccess(context, choirId);
  const row = await measureServerTiming(context, "d1", () =>
    context.env.DB.prepare(
      "SELECT trashed_at, trash_expires_at FROM scores WHERE id = ? AND choir_id = ?",
    )
      .bind(scoreId, choirId)
      .first<{ trashed_at: number | null; trash_expires_at: number | null }>());
  if (!row) return context.json({ error: "score_not_found" }, 404);
  return context.json(
    row.trashed_at === null
      ? { state: "active" as const }
      : { state: "trashed" as const, trashExpiresAt: row.trash_expires_at ?? undefined },
  );
});

scoreRoutes.get("/choirs/:choirId/scores/:scoreId/sync", async (context) => {
  const choirId = context.req.param("choirId");
  const scoreId = context.req.param("scoreId");
  const parsed = readerSyncQuerySchema.safeParse(context.req.query());
  if (!parsed.success) return context.json({ error: "invalid_sync_query" }, 400);
  const { principal, access } = await resolveContextChoirReadAccess(context, choirId);
  if (!principal) return context.json({ error: "forbidden" }, 403);
  const row = await measureServerTiming(context, "d1", () =>
    context.env.DB.prepare(
      `SELECT scores.id, scores.choir_id, scores.file_name, scores.updated_at,
            ${scoreAttachmentProjection(context)},
            scores.trashed_at, scores.trash_expires_at,
            versions.id AS version_id, versions.version_number,
            versions.size_bytes, versions.sha256, versions.etag,
            versions.page_count, versions.created_at AS version_created_at
     FROM scores
     INNER JOIN score_versions AS versions
       ON versions.id = scores.current_version_id AND versions.state = 'ready'
     WHERE scores.id = ? AND scores.choir_id = ?
       LIMIT 1`,
    )
      .bind(scoreId, choirId)
      .first<TrashedScoreRow>());
  if (!row) return context.json({ error: "score_not_found" }, 404);
  if (row.trashed_at !== null) {
    return context.json({
      state: "trashed" as const,
      trashExpiresAt: row.trash_expires_at ?? undefined,
    });
  }
  const scope = { choirId, scoreId, principal, membership: access.kind === "membership" ? access.membership : null,
    experience: await resolveScoreExperience(context, choirId, access.kind === "membership") };
  const layers = await readScoreLayers(context, scope);
  const ids = layers.layers.map(layer => layer.id).sort();
  const cursor = JSON.stringify(ids) === JSON.stringify(parsed.data.layerIds) ? parsed.data.cursor : 0;
  const annotations = await readScoreAnnotations(context, scope, cursor);
  return context.json({
    layers, annotations, experience: scope.experience,
    state: "active" as const,
    score: serializeScoreRow(row),
    permissions: { capabilities: access.kind === "membership" ? memberCapabilities(access.membership) : noCapabilities() },
  });
});

scoreRoutes.get("/choirs/:choirId/scores/uploads/:uploadId", async (context) => {
  const { membership } = await requireAction(context, context.req.param("choirId"), "uploadFiles");
  return readPdfUpload(context, membership.id, "");
});

scoreRoutes.get("/choirs/:choirId/scores/:scoreId/versions/uploads/:uploadId", async (context) => {
  const { membership } = await requireAction(context, context.req.param("choirId"), "modifyFiles");
  return readPdfUpload(context, membership.id, context.req.param("scoreId"));
});

scoreRoutes.post("/choirs/:choirId/scores", async (context) => {
  const choirId = context.req.param("choirId");
  const { membership } = await requireAction(context, choirId, "uploadFiles");
  const limited = await limitDriveMutation(context, membership.userId, "upload", 30, 60 * 60_000);
  if (limited) return limited;
  const parsed = await parsePdfUpload(context);
  if (parsed instanceof Response) return parsed;

  let operation: PdfUploadOperation | undefined;
  try {
    const inspected = await inspectPdf(parsed.data);
    if (parsed.uploadId) {
      operation = { id: parsed.uploadId, choirId, membershipId: membership.id, scoreId: "",
        fingerprint: JSON.stringify([parsed.fileName, inspected.sha256]) };
      const replay = await pdfUploadResponse(context, operation);
      if (replay) return replay;
    }
    const created = await createScoreVersion({
      env: context.env,
      choirId,
      membershipId: membership.id,
      fileName: parsed.fileName,
      fileNameKey: scoreFileNameKey(parsed.fileName),
      operation,
      pdf: {
        data: parsed.data,
        sizeBytes: parsed.data.byteLength,
        ...inspected,
      },
    });
    return context.json(
      {
        score: {
          id: created.scoreId,
          choirId,
          fileName: parsed.fileName,
          currentVersion: created.version,
          updatedAt: created.updatedAt,
        },
      },
      201,
    );
  } catch (error) {
    if (operation) {
      const replay = await pdfUploadResponse(context, operation);
      if (replay) return replay;
    }
    return uploadError(context, error);
  }
});

scoreRoutes.post("/choirs/:choirId/scores/:scoreId/versions", async (context) => {
  const choirId = context.req.param("choirId");
  const scoreId = context.req.param("scoreId");
  const { membership } = await requireAction(context, choirId, "modifyFiles");
  const limited = await limitDriveMutation(context, membership.userId, "upload", 30, 60 * 60_000);
  if (limited) return limited;
  const parsed = await parsePdfUpload(context);
  if (parsed instanceof Response) return parsed;

  if (parsed.expectedRevision === undefined) return context.json({ error: "revision_required" }, 400);

  let operation: PdfUploadOperation | undefined;
  try {
    const inspected = await inspectPdf(parsed.data);
    if (parsed.uploadId) {
      operation = { id: parsed.uploadId, choirId, membershipId: membership.id, scoreId,
        fingerprint: JSON.stringify([parsed.fileName, inspected.sha256, parsed.expectedRevision]) };
      const replay = await pdfUploadResponse(context, operation);
      if (replay) return replay;
    }
    const score = await createDatabase(context.env.DB).query.scores.findFirst({
      where: and(eq(scores.id, scoreId), eq(scores.choirId, choirId), isNull(scores.trashedAt)),
    });
    if (!score?.currentVersionId) return context.json({ error: "score_not_found" }, 404);
    if (score.versionRevision !== parsed.expectedRevision) return context.json({ error: "version_conflict" }, 409);
    const version = await stageScoreVersion({
      env: context.env,
      choirId,
      scoreId,
      currentVersionId: score.currentVersionId,
      expectedRevision: parsed.expectedRevision,
      operation,
      membershipId: membership.id,
      pdf: {
        data: parsed.data,
        sizeBytes: parsed.data.byteLength,
        ...inspected,
      },
    });
    return context.json({ version }, 201);
  } catch (error) {
    if (operation) {
      const replay = await pdfUploadResponse(context, operation);
      if (replay) return replay;
    }
    return uploadError(context, error);
  }
});

scoreRoutes.patch("/choirs/:choirId/scores/:scoreId", async (context) => {
  const choirId = context.req.param("choirId");
  const scoreId = context.req.param("scoreId");
  const { membership } = await requireAction(context, choirId, "modifyFiles");
  const parsed = scoreRenameRequestSchema.safeParse(
    await context.req.json().catch(() => null),
  );
  if (!parsed.success) {
    return context.json({ error: "invalid_file_name" }, 400);
  }

  try {
    const updated = await context.env.DB.prepare(
      `UPDATE scores SET file_name = ?, file_name_key = ?, updated_at = ?
       WHERE id = ? AND choir_id = ? AND ${operationPredicate("modifyFiles")} RETURNING id, trashed_at`,
    )
      .bind(
        parsed.data.fileName,
        scoreFileNameKey(parsed.data.fileName),
        Date.now(),
        scoreId,
        choirId,
        membership.id,
      )
      .first<{ id: string; trashed_at: number | null }>();
    if (!updated) return context.json({ error: "score_not_found" }, 404);
    return context.json({
      score: {
        id: updated.id,
        fileName: parsed.data.fileName,
        trashed: updated.trashed_at !== null,
      },
    });
  } catch (error) {
    if (isFilenameConflictError(error)) {
      return context.json({ error: "filename_conflict" }, 409);
    }
    throw error;
  }
});

scoreRoutes.delete("/choirs/:choirId/scores/:scoreId", async (context) => {
  const choirId = context.req.param("choirId");
  const scoreId = context.req.param("scoreId");
  const { membership } = await requireAction(context, choirId, "trashFiles");
  const now = Date.now();
  const moved = await context.env.DB.prepare(
    `UPDATE scores SET trashed_at = ?, trash_expires_at = ?, updated_at = ?
     WHERE id = ? AND choir_id = ? AND trashed_at IS NULL AND ${operationPredicate("trashFiles")}`,
  )
    .bind(now, now + TRASH_RETENTION_MS, now, scoreId, choirId, membership.id)
    .run();
  if (moved.meta.changes !== 1) {
    return context.json({ error: "score_not_found" }, 404);
  }
  return context.body(null, 204);
});

scoreRoutes.post("/choirs/:choirId/scores/:scoreId/restore", async (context) => {
  const choirId = context.req.param("choirId");
  const scoreId = context.req.param("scoreId");
  const { membership } = await requireAction(context, choirId, "trashFiles");
  const now = Date.now();
  try {
    const restored = await context.env.DB.prepare(
      `UPDATE scores
       SET trashed_at = NULL, trash_expires_at = NULL, updated_at = ?
       WHERE id = ? AND choir_id = ? AND trashed_at IS NOT NULL AND trash_expires_at > ? AND ${operationPredicate("trashFiles")}`,
    )
      .bind(now, scoreId, choirId, now, membership.id)
      .run();
    if (restored.meta.changes !== 1) {
      return context.json({ error: "score_not_found" }, 404);
    }
    return context.body(null, 204);
  } catch (error) {
    if (isFilenameConflictError(error)) {
      return context.json({ error: "filename_conflict" }, 409);
    }
    throw error;
  }
});

scoreRoutes.on(["GET", "HEAD"], "/choirs/:choirId/scores/:scoreId/pdf", (context) =>
  serveScorePdf(context),
);

scoreRoutes.on(
  ["GET", "HEAD"],
  "/choirs/:choirId/scores/:scoreId/versions/:versionId/pdf",
  (context) => serveScorePdf(context, context.req.param("versionId")),
);

async function serveScorePdf(
  context: Context<AppEnvironment>,
  requestedVersionId?: string,
) {
  const row = await resolveScorePdfVersion(context, requestedVersionId);
  if (!row || !row.etag) {
    return context.json({ error: "score_not_found" }, 404);
  }

  return serveStoredFile(context, {
    objectKey: row.object_key, sizeBytes: row.size_bytes, etag: row.etag,
    contentType: "application/pdf", unavailableCode: "score_file_unavailable",
    headers: { "X-Content-SHA256": row.sha256, "X-Score-Version": row.version_id },
  });
}

export async function resolveScorePdfVersion(context: Context<AppEnvironment>, requestedVersionId?: string) {
  const choirId = context.req.param("choirId") ?? "";
  const scoreId = context.req.param("scoreId") ?? "";
  const access = await resolveChoirAccess(context, choirId);
  const row = await measureServerTiming(context, "d1", () => context.env.DB.prepare(
    `SELECT scores.current_version_id, versions.id AS version_id,
            versions.object_key, versions.size_bytes, versions.etag,
            versions.sha256, versions.page_count
     FROM scores
     INNER JOIN score_versions AS versions
       ON versions.score_id = scores.id AND versions.state = 'ready'
     WHERE scores.id = ? AND scores.choir_id = ? AND scores.trashed_at IS NULL
       AND versions.purged_at IS NULL
       AND versions.id = COALESCE(?, scores.current_version_id)
       AND (versions.candidate_expires_at IS NULL OR (? = 1 AND versions.candidate_expires_at > ?))
       AND (versions.retention_expires_at IS NULL OR versions.retention_expires_at > ?)
     LIMIT 1`,
  )
    .bind(scoreId, choirId, requestedVersionId ?? null, access.capabilities.operations.operations.includes("modifyFiles") ? 1 : 0, Date.now(), Date.now())
    .first<PdfRow>());
  return row;
}

async function resolveChoirAccess(
  context: Context<AppEnvironment>,
  choirId: string,
) {
  const { access } = await resolveContextChoirReadAccess(context, choirId);
  return {
    kind: access.kind,
    capabilities: access.kind === "membership" ? memberCapabilities(access.membership) : noCapabilities(),
  };
}

async function requireAction(context: Context<AppEnvironment>, choirId: string, operation: Operation) {
  const principal = await resolveContextPrincipal(context);
  const membership = await requireOperation(
    context.env.DB,
    principal,
    choirId,
    operation,
  );
  return { membership };
}

async function loadStorage(context: Context<AppEnvironment>, choirId: string) {
  const choir = await context.env.DB.prepare(
    "SELECT storage_used_bytes, storage_limit_bytes FROM choirs WHERE id = ?",
  )
    .bind(choirId)
    .first<{ storage_used_bytes: number; storage_limit_bytes: number }>();
  return {
    usedBytes: choir?.storage_used_bytes ?? 0,
    limitBytes: choir?.storage_limit_bytes ?? 1,
  };
}

async function parsePdfUpload(
  context: Context<AppEnvironment>,
): Promise<Response | { data: ArrayBuffer; fileName: string; expectedRevision?: number; uploadId?: string }> {
  const contentLength = Number(context.req.header("Content-Length") ?? 0);
  if (contentLength > MAX_PDF_BYTES + 1024 * 1024) {
    return context.json({ error: "pdf_too_large" }, 413);
  }
  const form = await context.req.formData().catch(() => null);
  if (!form) return context.json({ error: "invalid_upload" }, 400);
  const file = form.get("file");
  if (!(file instanceof File)) {
    return context.json({ error: "pdf_required" }, 400);
  }
  if (file.size > MAX_PDF_BYTES) {
    return context.json({ error: "pdf_too_large" }, 413);
  }
  if (file.type && file.type !== "application/pdf") {
    return context.json({ error: "pdf_required" }, 415);
  }
  const fileName = scoreFileNameSchema.safeParse(file.name);
  if (!fileName.success) {
    return context.json({ error: "invalid_file_name" }, 400);
  }
  const revision = form.get("expectedRevision");
  const expectedRevision = revision === null ? undefined : Number(revision);
  if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) {
    return context.json({ error: "invalid_revision" }, 400);
  }
  const uploadId = pdfUploadIdSchema.optional().safeParse(form.get("uploadId") ?? undefined);
  if (!uploadId.success) return context.json({ error: "invalid_upload" }, 400);
  return { data: await file.arrayBuffer(), fileName: fileName.data, expectedRevision, uploadId: uploadId.data };
}

function uploadError(context: Context<AppEnvironment>, error: unknown) {
  if (error instanceof PdfValidationError) {
    const status = error.code === "pdf_too_large" ? 413 : 422;
    return context.json({ error: error.code }, status);
  }
  if (error instanceof StorageQuotaError) {
    return context.json({ error: "storage_quota_exceeded" }, 409);
  }
  if (error instanceof FilenameConflictError) {
    return context.json({ error: "filename_conflict" }, 409);
  }
  if (error instanceof ConcurrentReplacementError) {
    return context.json({ error: "replacement_in_progress" }, 409);
  }
  throw error;
}


interface ScoreRow {
  id: string;
  choir_id: string;
  file_name: string;
  updated_at: number;
  attachment_count?: number;
  music_xml_count?: number;
  has_generated_xml?: number;
  version_id: string;
  version_number: number;
  size_bytes: number;
  sha256: string;
  etag: string;
  page_count: number;
  version_created_at: number;
}

interface TrashedScoreRow extends ScoreRow {
  trashed_at: number;
  trash_expires_at: number;
}

function serializeScoreRow(row: ScoreRow) {
  return {
    id: row.id,
    choirId: row.choir_id,
    fileName: row.file_name,
    updatedAt: row.updated_at,
    ...(row.attachment_count !== undefined ? { attachmentCount: row.attachment_count } : {}),
    ...(row.music_xml_count !== undefined ? { musicXmlCount: row.music_xml_count } : {}),
    ...(row.has_generated_xml !== undefined ? { hasGeneratedXml: Boolean(row.has_generated_xml) } : {}),
    currentVersion: {
      id: row.version_id,
      versionNumber: row.version_number,
      sizeBytes: row.size_bytes,
      sha256: row.sha256,
      etag: row.etag,
      pageCount: row.page_count,
      createdAt: row.version_created_at,
    },
  };
}

function serializeTrashedScoreRow(row: TrashedScoreRow) {
  return {
    ...serializeScoreRow(row),
    trashedAt: row.trashed_at,
    trashExpiresAt: row.trash_expires_at,
  };
}

interface PdfRow {
  page_count: number;
  current_version_id: string;
  version_id: string;
  object_key: string;
  size_bytes: number;
  etag: string | null;
  sha256: string;
}

interface DriveBootstrapRow {
  is_preview_entry: 0 | 1;
  drive_id: string;
  drive_name: string;
  guest_admission_mode: "invite" | "open";
  storage_used_bytes: number;
  storage_limit_bytes: number;
  membership_id: string | null;
  permissions: string | null; management_scope: string | null; owner_membership_id: string;
  membership_status: "active" | "removed" | null;
  guest_access: 0 | 1;
  score_id: string | null;
  choir_id: string | null;
  file_name: string | null;
  updated_at: number | null;
  attachment_count?: number;
  music_xml_count?: number;
  has_generated_xml?: number;
  version_id: string | null;
  version_number: number | null;
  size_bytes: number | null;
  sha256: string | null;
  etag: string | null;
  page_count: number | null;
  version_created_at: number | null;
}

interface DriveBootstrapScoreRow extends DriveBootstrapRow {
  score_id: string;
  choir_id: string;
  file_name: string;
  updated_at: number;
  attachment_count?: number;
  music_xml_count?: number;
  has_generated_xml?: number;
  version_id: string;
  version_number: number;
  size_bytes: number;
  sha256: string;
  etag: string;
  page_count: number;
  version_created_at: number;
}
