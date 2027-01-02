import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  MAX_MATERIAL_ITEMS, materialCreateSchema, materialOrderSchema, materialScoresSchema, materialUpdateSchema, materialUploadSchema,
  type MaterialEntry,
} from "../../src/shared/drive-materials";
import { AuthorizationError } from "../auth/authorization";
import { resolveContextPrincipal } from "../auth/context-principal";
import type { AppEnvironment } from "../env";
import { memberCapabilities, operationPredicate, readPermissionMember, requireOperation } from "../permissions/access";
import type { Operation } from "../../src/shared/drive-permissions";
import { limitDriveMutation } from "../security/drive-rate-limit";
import { discardUnpublishedObject } from "../storage/object-deletion-queue";
import { putFixedLengthObject } from "../storage/put-fixed-length-object";
import { readResponseObject } from "../storage/read-response-object";

export const materialsRoutes = new Hono<AppEnvironment>();
const root = "/choirs/:choirId/materials";
// Writes use operationPredicate, which already checks for an active membership.
const activeMember = "EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND status = 'active')";
const entryColumns = "id, parent_id AS parentId, is_setlist AS isSetlist, kind, name, score_id AS scoreId, body_text AS text, url, size_bytes AS sizeBytes, updated_at AS updatedAt";

// D1 returns integer flags. Leave ordinary entries and old breadcrumbs unchanged.
function materialRow({ isSetlist, ...row }: Record<string, unknown>) {
  return isSetlist === 1 ? { ...row, isSetlist: true } : row;
}

async function member(context: Context<AppEnvironment>, choirId: string, operation?: Operation) {
  const principal = await resolveContextPrincipal(context);
  const owner = context.req.header("X-Same-Page-Owner-User-Id");
  const result = operation ? await requireOperation(context.env.DB, principal, choirId, operation)
    : await readPermissionMember(context.env.DB, principal, choirId).catch(error => {
      // Preserve the legacy forbidden response. Only an authenticated,
      // owner-matched membership lookup can withdraw access drive-wide.
      if (error instanceof AuthorizationError && principal?.kind === "user" && owner === principal.userId) {
        context.header("X-Same-Page-Membership", "revoked");
      }
      throw error;
    });
  if (result.status !== "active" || ((operation || owner !== undefined) && owner !== result.userId)) throw new AuthorizationError();
  return result;
}

// File grants retain their individual actions. An arranger can use only
// dedicated setlists and their references. Recheck the target in the write
// as an ID may be deleted and reused between the read and the mutation.
const inSetlist = (parent: string) =>
  `EXISTS (SELECT 1 FROM drive_materials list WHERE list.choir_id = ?1 AND list.id = ${parent} AND list.is_setlist = 1)`;

async function materialWriter(context: Context<AppEnvironment>, choirId: string, operation: Operation,
  target: "create" | "folder" | "reference" | null, id: string | null) {
  const writer = await member(context, choirId);
  if (context.req.header("X-Same-Page-Owner-User-Id") !== writer.userId) throw new AuthorizationError();
  const rights = memberCapabilities(writer);
  if (rights.operations.operations.includes(operation)) return { ...writer, permission: operation };
  if (!writer.arrange_setlists || !target) throw new AuthorizationError();
  if (target !== "create") {
    const condition = target === "reference" ? `kind = 'score' AND ${inSetlist("drive_materials.parent_id")}` : "is_setlist = 1";
    if (!id || !await context.env.DB.prepare(`SELECT 1 FROM drive_materials WHERE choir_id = ?1 AND id = ?2 AND ${condition}`)
      .bind(choirId, id).first()) throw new AuthorizationError();
  }
  return { ...writer, permission: "arrangeSetlists" as const };
}

const sameReference = `SELECT id FROM drive_materials
  WHERE choir_id = ?1 AND parent_id IS ?3 AND score_id = ?6 AND kind = 'score' AND ready = 1`;
const insert = (skipExisting = false, permission: Operation | "arrangeSetlists" = "uploadFiles") => `INSERT INTO drive_materials (choir_id, id, parent_id, kind, name, position, score_id, body_text, url, object_key, size_bytes, ready, updated_at, is_setlist)
  SELECT ?1, ?2, ?3, ?4, source.name,
    COALESCE((SELECT MAX(position) + 1 FROM drive_materials WHERE choir_id = ?1 AND parent_id IS ?3), 0),
    ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13
  FROM (
    SELECT ?5 AS name WHERE ?6 IS NULL
    UNION ALL
    SELECT s.file_name FROM scores s JOIN score_versions v ON v.id = s.current_version_id
    WHERE ?6 IS NOT NULL AND s.choir_id = ?1 AND s.id = ?6 AND s.file_name <> ''
      AND s.trashed_at IS NULL AND s.purged_at IS NULL AND v.state = 'ready'
  ) AS source
  WHERE (?3 IS NULL OR EXISTS (SELECT 1 FROM drive_materials WHERE choir_id = ?1 AND id = ?3 AND kind = 'folder' AND ready = 1 AND (is_setlist = 0 OR ?4 = 'score')))
    AND (SELECT COUNT(*) FROM drive_materials WHERE choir_id = ?1 AND parent_id IS ?3) < ${MAX_MATERIAL_ITEMS}
    ${skipExisting ? `AND NOT EXISTS (${sameReference})` : ""}
    AND ${operationPredicate(permission)}
    ${permission === "arrangeSetlists" ? `AND (?13 = 1 OR (?4 = 'score' AND ${inSetlist("?3")}))` : ""}
  ON CONFLICT(choir_id, id) DO NOTHING`;
const reserveFile = `${insert()} RETURNING id,
  CASE WHEN EXISTS (SELECT 1 FROM choirs WHERE id = ?1 AND plan = 'free') THEN size_bytes ELSE 0 END AS platformBytes`;

for (const path of [root, `${root}/*`]) {
  materialsRoutes.use(path, async (context, next) => {
    context.header("Cache-Control", "private, no-store");
    await next();
  });
}

materialsRoutes.get(root, async context => {
  const choirId = context.req.param("choirId");
  const reader = await member(context, choirId);
  const folder = z.uuid().nullable().safeParse(context.req.query("folder") ?? null);
  if (!folder.success) return context.json({ error: "invalid_material" }, 400);
  const parentId = folder.data;
  const db = context.env.DB;
  const items = db.prepare(`SELECT ${entryColumns} FROM drive_materials WHERE choir_id = ? AND parent_id IS ? AND ready = 1 AND ${activeMember}
    ORDER BY position, id`).bind(choirId, parentId, reader.id);
  if (parentId === null) return context.json({ ancestors: [], items: (await items.all()).results.map(materialRow) });

  const [directory, entries] = await db.batch<Record<string, unknown>>([
    db.prepare(`WITH RECURSIVE ancestors(id, name, parent_id, depth, is_setlist) AS (
      SELECT id, name, parent_id, 0, is_setlist FROM drive_materials WHERE choir_id = ?1 AND id = ?2 AND kind = 'folder' AND ${activeMember}
      UNION ALL SELECT m.id, m.name, m.parent_id, a.depth + 1, m.is_setlist FROM drive_materials m
        JOIN ancestors a ON m.id = a.parent_id WHERE m.choir_id = ?1
    ) SELECT id, name, is_setlist AS isSetlist FROM ancestors ORDER BY depth DESC`).bind(choirId, parentId, reader.id),
    items,
  ]);
  if (directory.results.length === 0) return context.json({ error: "not_found" }, 404);
  return context.json({ ancestors: directory.results.map(materialRow), items: entries.results.map(materialRow) });
});

materialsRoutes.post(root, async context => {
  const choirId = context.req.param("choirId");
  const data = materialCreateSchema.safeParse(await context.req.json().catch(() => null));
  if (!data.success) return context.json({ error: "invalid_material" }, 400);
  const value = data.data;
  const target = value.kind === "folder" && value.isSetlist ? "create" : value.kind === "score" ? "folder" : null;
  const writer = await materialWriter(context, choirId, "uploadFiles", target, value.parentId);
  const limited = await limitDriveMutation(context, writer.userId, "materials-create", 90);
  if (limited) return limited;
  const scoreId = value.kind === "score" ? value.scoreId : null;
  const name = value.kind === "score" ? null : value.name;
  // Opt in so older clients can still intentionally repeat a score in a program.
  const skipExisting = scoreId !== null && context.req.query("skipExisting") === "1";
  const inserted = await context.env.DB.prepare(`${insert(skipExisting, writer.permission)} RETURNING ${entryColumns}`).bind(choirId, value.id, value.parentId, value.kind, name,
    scoreId, value.kind === "text" ? value.text : null, value.kind === "link" ? value.url : null, null, 0, 1, Date.now(),
    Number(value.kind === "folder" && !!value.isSetlist), writer.id).first<Record<string, unknown>>();
  if (inserted) return context.json({ id: value.id, entry: context.req.query("receipt") === "entry" ? materialRow(inserted) : undefined }, 201);
  // Missing scores take precedence over replays, even when the material ID already exists.
  const existing = await context.env.DB.prepare(`SELECT (
    SELECT id FROM drive_materials WHERE choir_id = ?1 AND parent_id IS ?3 AND kind = ?4
      AND ${operationPredicate(writer.permission)}
      AND ((?7 = 0 AND id = ?2) OR (?7 = 1 AND score_id = ?6 AND ready = 1))
    LIMIT 1
  ) AS id WHERE ?6 IS NULL OR EXISTS (
    SELECT 1 FROM scores WHERE choir_id = ?1 AND id = ?6 AND file_name <> ''
  )`).bind(choirId, value.id, value.parentId, value.kind, writer.id, scoreId, Number(skipExisting)).first<{ id: string | null }>();
  if (!existing) return context.json({ error: "not_found" }, 404);
  return existing.id ? context.json({ id: existing.id }) : context.json({ error: "material_conflict" }, 409);
});

materialsRoutes.post(`${root}/scores`, async context => {
  const choirId = context.req.param("choirId");
  const data = materialScoresSchema.safeParse(await context.req.json().catch(() => null));
  if (!data.success) return context.json({ error: "invalid_material" }, 400);
  const { parentId, references, append } = data.data;
  const writer = await materialWriter(context, choirId, "uploadFiles", "folder", parentId);
  const limited = await limitDriveMutation(context, writer.userId, "materials-create", 90);
  if (limited) return limited;
  const db = context.env.DB;
  // Append in selection order. Pending uploads also reserve space in the folder.
  // Read back in the same transaction, including references from a lost response.
  const [, confirmed] = await db.batch<Record<string, unknown>>([
    db.prepare(`WITH siblings AS MATERIALIZED (
      SELECT position, score_id FROM drive_materials WHERE choir_id = ?1 AND parent_id IS ?2
    )
    INSERT INTO drive_materials (choir_id, id, parent_id, kind, name, position, score_id, updated_at)
    SELECT ?1, r.value->>'id', ?2, 'score', s.file_name,
      (SELECT COALESCE(MAX(position) + 1, 0) FROM siblings) + r.key, s.id, ?4
    FROM json_each(?3) r JOIN scores s ON s.id = r.value->>'scoreId' AND s.choir_id = ?1
      JOIN score_versions v ON v.id = s.current_version_id AND v.state = 'ready'
    WHERE s.file_name <> '' AND s.trashed_at IS NULL AND s.purged_at IS NULL
      AND ${append ? inSetlist("?2") : "NOT EXISTS (SELECT 1 FROM siblings WHERE score_id = s.id)"}
      AND (?2 IS NULL OR EXISTS (SELECT 1 FROM drive_materials WHERE choir_id = ?1 AND id = ?2 AND kind = 'folder' AND ready = 1))
      AND ${operationPredicate(writer.permission)} ${writer.permission === "arrangeSetlists" ? "AND " + inSetlist("?2") : ""}
    ORDER BY r.key LIMIT MAX(0, ${MAX_MATERIAL_ITEMS} - (SELECT COUNT(*) FROM siblings))
    ON CONFLICT(choir_id, id) DO NOTHING`).bind(choirId, parentId, JSON.stringify(references), Date.now(), writer.id),
    db.prepare(`SELECT ${entryColumns} FROM drive_materials
      WHERE choir_id = ? AND parent_id IS ? AND kind = 'score' AND ready = 1
        AND ${append ? "id" : "score_id"} IN (SELECT value FROM json_each(?)) AND ${operationPredicate(writer.permission)}
      ORDER BY position, id`).bind(choirId, parentId, JSON.stringify(references.map(row => append ? row.id : row.scoreId)), writer.id),
  ]);
  return context.json({ entries: confirmed.results.map(materialRow) });
});

materialsRoutes.post(`${root}/move`, async context => {
  const choirId = context.req.param("choirId");
  const data = z.object({
    parentId: z.uuid().nullable(),
    path: z.array(z.uuid()),
    items: z.array(z.object({ id: z.uuid(), updatedAt: z.number().int().nonnegative() })).min(1).max(MAX_MATERIAL_ITEMS),
  }).safeParse(await context.req.json().catch(() => null));
  if (!data.success) return context.json({ error: "invalid_material" }, 400);
  const { parentId, path, items } = data.data;
  const destination = path.at(-1) ?? null;
  if (destination === parentId || new Set(items.map(item => item.id)).size !== items.length ||
      items.some(item => path.includes(item.id))) return context.json({ error: "invalid_material" }, 400);
  const writer = await materialWriter(context, choirId, "modifyFiles", "folder", items[0].id);
  // Match every edge from the root. A stale or truncated breadcrumb cannot hide a cycle.
  // Materialize both the selection and the append positions before the first update.
  const moved = await context.env.DB.prepare(`WITH siblings AS MATERIALIZED (
    SELECT position, score_id FROM drive_materials WHERE choir_id = ?1 AND parent_id IS ?3
  ), targets AS MATERIALIZED (
    SELECT m.id, m.score_id, ROW_NUMBER() OVER (ORDER BY m.position, m.id) +
      COALESCE((SELECT MAX(position) FROM siblings), -1) AS next_position
    FROM json_each(?4) j JOIN drive_materials m ON m.choir_id = ?1 AND m.id = json_extract(j.value, '$.id')
    WHERE m.ready = 1 AND m.parent_id IS ?2 AND m.updated_at = json_extract(j.value, '$.updatedAt')
      ${writer.permission === "arrangeSetlists" ? "AND m.is_setlist = 1" : ""}
      AND (?2 IS NULL OR EXISTS (SELECT 1 FROM drive_materials WHERE choir_id = ?1 AND id = ?2
        AND kind = 'folder' AND is_setlist = 0 AND ready = 1))
      AND NOT EXISTS (SELECT 1 FROM siblings WHERE score_id = m.score_id)
      AND (SELECT COUNT(*) FROM siblings) + json_array_length(?4) <= ${MAX_MATERIAL_ITEMS}
      AND (SELECT COUNT(*) FROM json_each(?5) p JOIN drive_materials f ON f.choir_id = ?1 AND f.id = p.value
        WHERE f.kind = 'folder' AND f.is_setlist = 0 AND f.ready = 1
          AND f.parent_id IS CASE WHEN p.key > 0 THEN json_extract(?5, '$[' || (p.key - 1) || ']') END) = json_array_length(?5)
      AND ${operationPredicate(writer.permission)}
  ) UPDATE drive_materials SET parent_id = ?3, position = (SELECT next_position FROM targets WHERE targets.id = drive_materials.id)
    WHERE choir_id = ?1 AND id IN (SELECT id FROM targets)
      AND (SELECT COUNT(*) FROM targets) = json_array_length(?4)
      AND (SELECT COUNT(score_id) = COUNT(DISTINCT score_id) FROM targets) RETURNING id`)
    .bind(choirId, parentId, destination, JSON.stringify(items), JSON.stringify(path), writer.id).all<{ id: string }>();
  if (!moved.results.length) return context.json({ error: "material_conflict" }, 409);
  return context.json({ ids: moved.results.map(row => row.id) });
});

materialsRoutes.post(`${root}/remove-scores`, async context => {
  const choirId = context.req.param("choirId");
  const data = z.object({
    parentId: z.uuid().nullable(),
    ids: z.array(z.uuid()).min(1).max(MAX_MATERIAL_ITEMS),
  }).safeParse(await context.req.json().catch(() => null));
  if (!data.success) return context.json({ error: "invalid_material" }, 400);
  const { parentId, ids } = data.data;
  const writer = await materialWriter(context, choirId, "trashFiles", "folder", parentId);
  // Freeze the complete selection before removing anything, including on stale retries.
  const removed = await context.env.DB.prepare(`WITH targets AS MATERIALIZED (
    SELECT id FROM drive_materials WHERE choir_id = ?1 AND parent_id IS ?2 AND kind = 'score' AND ready = 1
      AND id IN (SELECT value FROM json_each(?3))
      AND ${operationPredicate(writer.permission)} ${writer.permission === "arrangeSetlists" ? "AND " + inSetlist("?2") : ""}
  ) DELETE FROM drive_materials WHERE choir_id = ?1 AND id IN (SELECT id FROM targets)
    AND (SELECT COUNT(*) FROM targets) = json_array_length(?3) RETURNING id`)
    .bind(choirId, parentId, JSON.stringify(ids), writer.id).all<{ id: string }>();
  if (!removed.results.length) return context.json({ error: "material_conflict" }, 409);
  return context.json({ ids: removed.results.map(row => row.id) });
});

materialsRoutes.put(`${root}/file/:id`, async context => {
  const choirId = context.req.param("choirId");
  const writer = await member(context, choirId, "uploadFiles");
  const limited = await limitDriveMutation(context, writer.userId, "materials-upload", 30);
  if (limited) return limited;
  const value = materialUploadSchema.safeParse({
    id: context.req.param("id"), parentId: context.req.query("folder") ?? null,
    name: context.req.query("name"), size: Number(context.req.header("Content-Length")),
  });
  const body = context.req.raw.body;
  if (!value.success || !body) return context.json({ error: "invalid_material" }, 400);
  const { id, parentId, name, size } = value.data;
  const { DB: db, SCORES_BUCKET: bucket } = context.env;
  const key = `choirs/${choirId}/materials/${id}/${crypto.randomUUID()}`;
  const reserved = await db.prepare(reserveFile).bind(choirId, id, parentId, "file", name, null, null, null, key, size, 0, Date.now(),
    0, writer.id).first<{ id: string; platformBytes: number }>();
  if (!reserved) {
    const existing = await db.prepare(`SELECT ready FROM drive_materials WHERE choir_id = ? AND id = ? AND parent_id IS ?
      AND kind = 'file' AND name = ? AND size_bytes = ? AND ${activeMember}`).bind(choirId, id, parentId, name, size, writer.id).first<number>("ready");
    return existing === 1 ? context.json({ id }) : context.json({ error: "material_conflict" }, 409);
  }
  try {
    const stored = await putFixedLengthObject(bucket, key, body, size).catch(() => null);
    if (!stored) throw new Error("material_transfer_failed");
    const published = await db.prepare(`UPDATE drive_materials SET ready = 1, updated_at = ?,
      position = COALESCE((SELECT MAX(sibling.position) + 1 FROM drive_materials sibling
        WHERE sibling.choir_id = drive_materials.choir_id AND sibling.parent_id IS drive_materials.parent_id AND sibling.ready = 1), 0)
      WHERE choir_id = ? AND id = ?
      AND object_key = ? AND ready = 0 AND ${operationPredicate("uploadFiles")} RETURNING ${entryColumns}`)
      .bind(Date.now(), choirId, id, key, writer.id).first<Record<string, unknown>>();
    if (!published) throw new AuthorizationError();
    return context.json({ id, entry: context.req.query("receipt") === "entry" ? materialRow(published) : undefined }, 201);
  } catch (error) {
    await discardUnpublishedObject(db, key, reserved.platformBytes,
      db.prepare("DELETE FROM drive_materials WHERE choir_id = ? AND id = ? AND object_key = ? AND ready = 0").bind(choirId, id, key),
    );
    if (error instanceof AuthorizationError) throw error;
    return context.json({ error: "material_upload_failed" }, 502);
  }
});

materialsRoutes.get(`${root}/file/:id`, async context => {
  const choirId = context.req.param("choirId");
  const reader = await member(context, choirId);
  const entry = await context.env.DB.prepare(`SELECT name, object_key, updated_at FROM drive_materials
    WHERE choir_id = ? AND id = ? AND kind = 'file' AND ready = 1 AND ${activeMember}`)
    .bind(choirId, context.req.param("id"), reader.id).first<{ name: string; object_key: string; updated_at: number }>();
  if (!entry) return context.json({ error: "not_found" }, 404);

  const { object, body } = await readResponseObject(context.req.raw, context.env.SCORES_BUCKET, entry.object_key);
  if (!object) return context.json({ error: "not_found" }, 404);
  const headers = {
    "Content-Type": "application/octet-stream",
    "Content-Length": String(object.size),
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(entry.name).replace(/['()*]/g, char => "%" + char.charCodeAt(0).toString(16))}`,
    "X-Content-Type-Options": "nosniff",
    "X-Same-Page-Material-Revision": String(entry.updated_at),
    "Cache-Control": "private, no-store",
  };
  return new Response(body, { headers });
});

materialsRoutes.put(`${root}/order`, async context => {
  const choirId = context.req.param("choirId");
  const value = materialOrderSchema.safeParse(await context.req.json().catch(() => null));
  if (!value.success) return context.json({ error: "invalid_material" }, 400);
  const { parentId, previous, order } = value.data;
  const writer = await materialWriter(context, choirId, "modifyFiles", "folder", parentId);
  const changed = await context.env.DB.prepare(`WITH current AS MATERIALIZED (
    SELECT json_group_array(id) AS ids FROM (SELECT id FROM drive_materials
      WHERE choir_id = ?1 AND parent_id IS ?2 AND ready = 1 ORDER BY position, id)
  ) UPDATE drive_materials SET position = (SELECT CAST(key AS INTEGER) FROM json_each(?4) WHERE value = drive_materials.id)
    WHERE choir_id = ?1 AND parent_id IS ?2 AND ready = 1 AND (SELECT ids FROM current) = ?3
      AND ${operationPredicate(writer.permission)} ${writer.permission === "arrangeSetlists" ? "AND " + inSetlist("?2") : ""}`)
    .bind(choirId, parentId, JSON.stringify(previous), JSON.stringify(order), writer.id).run();
  return changed.meta.changes === order.length ? context.body(null, 204) : context.json({ error: "material_conflict" }, 409);
});

// Older installed shells cannot send a baseline. Only entries that have never
// received a versioned edit still accept that shape during the transition.
const compatibleUpdateSchema = materialUpdateSchema.partial({ expectedUpdatedAt: true });

materialsRoutes.patch(`${root}/:id`, async context => {
  const choirId = context.req.param("choirId");
  const writer = await materialWriter(context, choirId, "modifyFiles", "folder", context.req.param("id"));
  const value = compatibleUpdateSchema.safeParse(await context.req.json().catch(() => null));
  if (!value.success) return context.json({ error: "invalid_material" }, 400);
  const { name, text, url, expectedUpdatedAt } = value.data;
  const changed = await context.env.DB.prepare(`UPDATE drive_materials SET name = ?1, body_text = COALESCE(?2, body_text),
    url = COALESCE(?3, url), updated_at = MAX(?4, updated_at + 1), edit_version_required = (?5 IS NOT NULL)
    WHERE choir_id = ?6 AND id = ?7 AND ready = 1 AND kind <> 'score'
      AND (updated_at = ?5 OR (?5 IS NULL AND edit_version_required = 0))
      AND (?2 IS NULL OR kind = 'text') AND (?3 IS NULL OR kind = 'link') AND ${operationPredicate(writer.permission)} ${writer.permission === "arrangeSetlists" ? "AND is_setlist = 1" : ""} RETURNING ${entryColumns}`)
    .bind(name, text ?? null, url ?? null, Date.now(), expectedUpdatedAt ?? null, choirId, context.req.param("id"), writer.id).first<Record<string, unknown>>();
  if (!changed) return context.json({ error: "material_conflict" }, 409);
  return context.req.query("receipt") === "entry" ? context.json({ entry: materialRow(changed) }) : context.body(null, 204);
});

// Both preview and commit walk the same tree, including pending uploads.
// File permissions apply drive-wide. Never allow the setlist-only fallback.
const selectionSchema = z.object({
  parentId: z.uuid().nullable(),
  ids: z.array(z.uuid()).min(1).max(MAX_MATERIAL_ITEMS),
}).refine(({ ids }) => new Set(ids).size === ids.length);

// Keep the six-field receipt compatible. Roots are siblings ordered by ID
// (also built locally for leaves). Descendants encode each directory's saved
// sequence, including repeated references, in the order of the receipt rows.
const removalOrder = "parent_id, child_position, id";
const folderTree = `WITH RECURSIVE roots AS MATERIALIZED (
  SELECT id, parent_id, name, kind, score_id, is_setlist, updated_at, ready, NULL AS child_position
  FROM drive_materials WHERE choir_id = ?1 AND id IN (SELECT value FROM json_each(?2, '$.ids'))
    AND CASE WHEN json_extract(?2, '$.single') THEN kind = 'folder' AND is_setlist = 0
      ELSE parent_id IS json_extract(?2, '$.parentId') END
), tree AS MATERIALIZED (
  SELECT * FROM roots WHERE (SELECT COUNT(*) FROM roots) = json_array_length(?2, '$.ids')
  UNION ALL SELECT m.id, m.parent_id, m.name, m.kind, m.score_id, m.is_setlist, m.updated_at, m.ready, m.position
  FROM drive_materials m JOIN tree t ON m.parent_id = t.id
    WHERE m.choir_id = ?1
)`;

materialsRoutes.get(`${root}/:id/removal`, previewRemoval);
materialsRoutes.post(`${root}/removal`, previewRemoval);
async function previewRemoval(context: Context<AppEnvironment>) {
  const choirId = context.req.param("choirId")!;
  const writer = await member(context, choirId, "trashFiles");
  const id = context.req.param("id");
  const selection = id ? { single: true, ids: [id] } : selectionSchema.safeParse(await context.req.json().catch(() => null)).data;
  if (!selection) return context.json({ error: "invalid_material" }, 400);
  const rows = await context.env.DB.prepare(`${folderTree}
    SELECT id, parent_id AS parentId, name, kind, score_id AS scoreId, is_setlist AS isSetlist,
      updated_at AS updatedAt, ready FROM tree WHERE ${operationPredicate("trashFiles")} ORDER BY ${removalOrder}`)
    .bind(choirId, JSON.stringify(selection), writer.id).all();
  if (!rows.results.length || rows.results.some(item => !item.ready)) return context.json({ error: "material_conflict" }, 409);
  return context.json(rows.results);
}

materialsRoutes.delete(`${root}/:id/tree`, commitRemoval);
materialsRoutes.post(`${root}/remove`, commitRemoval);
async function commitRemoval(context: Context<AppEnvironment>) {
  const choirId = context.req.param("choirId")!;
  const id = context.req.param("id");
  const writer = await member(context, choirId, "trashFiles");
  const input = z.object({
    selection: selectionSchema.optional(),
    requestId: z.uuid(),
    previous: z.array(z.tuple([z.uuid(), z.uuid().nullable(), z.number().int(), z.string(), z.string().nullable(), z.number().int()])).min(1),
  }).safeParse(await context.req.json().catch(() => null));
  if (!input.success) return context.json({ error: "invalid_material" }, 400);
  const { previous, requestId } = input.data;
  const selection = id ? { single: true, ids: [id] } : input.data.selection;
  if (!selection) return context.json({ error: "invalid_material" }, 400);
  const db = context.env.DB;
  // Freeze membership before the first DELETE. A pending upload, a changed
  // tree or a revoked grant invalidates the entire confirmation.
  const removed = await db.prepare(`${folderTree}, confirmed AS MATERIALIZED (
    SELECT id FROM tree WHERE NOT EXISTS (SELECT 1 FROM tree WHERE ready = 0)
      AND (SELECT json_group_array(json_array(id, parent_id, updated_at, kind, score_id, is_setlist))
        FROM (SELECT * FROM tree ORDER BY ${removalOrder})) = ?3
      AND ${operationPredicate("trashFiles")}
  ) DELETE FROM drive_materials WHERE choir_id = ?1 AND id IN confirmed`)
    .bind(choirId, JSON.stringify(selection), JSON.stringify(previous), writer.id).run();
  // No durable receipt: a missing folder cannot prove who deleted it.
  if (!removed.meta.changes) return context.json({ error: "material_conflict" }, 409);
  context.header("X-Same-Page-Removal-Id", requestId);
  return context.body(null, 204);
}

materialsRoutes.delete(`${root}/:id`, async context => {
  const choirId = context.req.param("choirId");
  const writer = await materialWriter(context, choirId, "trashFiles",
    context.req.query("setlist") === "1" ? null : "reference", context.req.param("id"));
  if (context.req.query("setlist") === "1") {
    const baseline = z.object({ previous: z.array(z.uuid()).max(MAX_MATERIAL_ITEMS), updatedAt: z.number().int() })
      .safeParse(await context.req.json().catch(() => null));
    if (!baseline.success) return context.json({ error: "invalid_material" }, 400);
    // Freeze both membership and permission before deleting any row. A stale
    // confirmation cannot remove a newly added reference or a regular folder.
    const removed = await context.env.DB.prepare(`WITH target AS MATERIALIZED (
      SELECT id FROM drive_materials WHERE choir_id = ?1 AND id = ?2 AND is_setlist = 1 AND updated_at = ?3
        AND (SELECT json_group_array(id) FROM (SELECT id FROM drive_materials
          WHERE choir_id = ?1 AND parent_id = ?2 ORDER BY position, id)) = ?4
        AND ${operationPredicate("trashFiles")}
    ) DELETE FROM drive_materials WHERE choir_id = ?1 AND
      (id IN target OR (parent_id IN target AND kind = 'score'))`)
      .bind(choirId, context.req.param("id"), baseline.data.updatedAt, JSON.stringify(baseline.data.previous), writer.id).run();
    return removed.meta.changes ? context.body(null, 204) : context.json({ error: "material_conflict" }, 409);
  }
  const removed = await context.env.DB.prepare(`DELETE FROM drive_materials WHERE choir_id = ? AND id = ? AND ready = 1
    AND NOT EXISTS (SELECT 1 FROM drive_materials child WHERE child.choir_id = drive_materials.choir_id AND child.parent_id = drive_materials.id)
    AND ${operationPredicate(writer.permission)} ${writer.permission === "arrangeSetlists" ? `AND kind = 'score' AND ${inSetlist("drive_materials.parent_id")}` : ""} RETURNING id`)
    .bind(choirId, context.req.param("id"), writer.id).first<Pick<MaterialEntry, "id">>();
  return removed ? context.body(null, 204) : context.json({ error: "material_conflict" }, 409);
});

export async function cleanupPendingMaterials(db: D1Database) {
  await db.prepare(`DELETE FROM drive_materials WHERE rowid IN (
    SELECT rowid FROM drive_materials WHERE ready = 0 AND updated_at <= ? ORDER BY updated_at LIMIT 100
  )`).bind(Date.now() - 3600000).run();
}
