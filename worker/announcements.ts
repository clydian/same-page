import { Hono } from "hono";
import { z } from "zod";
import { bodyLimit, titleLimit, type Announcement, type Bulletin } from "../src/shared/announcements";
import { resolveContextPrincipal } from "./auth/context-principal";
import type { AppEnvironment } from "./env";
import { limitDriveMutation } from "./security/drive-rate-limit";

export const announcementRoutes = new Hono<AppEnvironment>();
const fields = z.object({
  title: z.string().trim().min(1).max(titleLimit),
  body: z.string().trim().min(1).max(bodyLimit),
});
const target = z.object({ id: z.uuid(), revision: z.int().positive() });
const mutation = z.discriminatedUnion("action", [
  fields.extend({ action: z.literal("publish"), id: z.uuid() }),
  fields.extend({ action: z.literal("edit"), ...target.shape }),
  target.extend({ action: z.literal("delete") }),
]);

const actor = `WITH actor AS (
 SELECT m.id,(m.is_owner OR m.manage_announcements) AS manage FROM membership_capabilities m
 JOIN choirs c ON c.id=m.choir_id
 WHERE m.choir_id=?1 AND m.user_id=?2 AND c.is_preview_entry=0)`;
const version = "(SELECT coalesce(max(revision),0) FROM drive_announcements WHERE choir_id=?1)";

announcementRoutes.on(["GET", "POST"], "/choirs/:choirId/announcements", async (c) => {
  c.header("Cache-Control", "private, no-store");
  const p = await resolveContextPrincipal(c);
  if (p?.kind !== "user" || p.userId !== c.req.header("X-Same-Page-Owner-User-Id"))
    return c.json({ error: "login" }, 401);
  const drive = c.req.param("choirId");
  const db = c.env.DB;
  const query = (sql: string, ...args: (number | string | null)[]) =>
    db.prepare(actor + " " + sql).bind(drive, p.userId, ...args);
  const all = c.req.query("all") === "1";
  // Once a device has fetched history, replace it atomically when anything
  // changes. A normal Home read still needs at most three rows.
  const known = c.req.query("historyVersion");
  const history = known === undefined ? null : Number(known);
  const statements = [
    query(`SELECT manage,${version} AS version FROM actor`),
    query(
      `SELECT id,title,body,published,revision FROM drive_announcements
      WHERE choir_id=?1 AND title IS NOT NULL AND EXISTS(SELECT 1 FROM actor)
      ORDER BY published DESC,id DESC LIMIT CASE WHEN ?4 <> ${version} THEN -1 ELSE ?3 END`,
      all ? -1 : 3,
      Number.isSafeInteger(history) ? history : null,
    ),
  ];
  if (c.req.method === "POST") {
    const limited = await limitDriveMutation(c, p.userId, "announcement", 30);
    if (limited) return limited;
    const parsed = mutation.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "invalid" }, 400);
    const op = parsed.data;
    const title = op.action === "delete" ? null : op.title;
    const body = op.action === "delete" ? null : op.body;
    const write =
      op.action === "publish"
        ? query(
            `INSERT INTO drive_announcements(choir_id,id,author,editor,published,revision,title,body)
         SELECT ?1,?3,id,id,?4,${version}+1,?5,?6 FROM actor WHERE manage
         ON CONFLICT(choir_id,id) DO NOTHING`,
            op.id,
            Date.now(),
            title,
            body,
          )
        : query(
            `UPDATE drive_announcements SET title=?4,body=?5,editor=(SELECT id FROM actor),revision=${version}+1
         WHERE choir_id=?1 AND id=?3 AND revision=?6 AND title IS NOT NULL AND EXISTS(SELECT 1 FROM actor WHERE manage)`,
            op.id,
            title,
            body,
            op.revision,
          );
    // A lost response can be retried against the same id and desired content.
    statements.unshift(
      write,
      query(
        `SELECT 1 FROM drive_announcements WHERE choir_id=?1 AND id=?3
      AND title IS ?4 AND body IS ?5 AND editor=(SELECT id FROM actor WHERE manage)`,
        op.id,
        title,
        body,
      ),
    );
  }
  const results = await db.batch<Record<string, unknown>>(statements);
  const rows = results.pop()!.results as Announcement[];
  const access = results.pop()!.results[0];
  if (!access) return c.json({ error: "announcement_access_revoked" }, 403);
  if (results.length && !access.manage) return c.json({ error: "forbidden" }, 403);
  if (results.length && !results[1].results.length) return c.json({ error: "conflict" }, 409);
  const complete = all || (Number.isSafeInteger(history) && history !== access.version);
  return c.json({
    items: complete ? rows : rows.slice(0, 2),
    more: !complete && rows.length > 2,
    version: Number(access.version),
    manage: Boolean(access.manage),
  } satisfies Bulletin);
});
