import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnvironment } from "../env";
import { resolveContextChoirReadAccess } from "../auth/choir-read-access";
import { limitDriveMutation } from "../security/drive-rate-limit";
import { supportsMusicXml } from "../attachments/protocol";
import { selection, type Evidence } from "../../src/shared/score-assistant";
import { analyze, configuration } from "./responses";
import { hashRateLimitIdentity } from "../security/rate-limit";
import { extract, parseScore } from "./passage";

export const assistantRoutes = new Hono<AppEnvironment>();

assistantRoutes.post(
  "/choirs/:choirId/scores/:scoreId/assistant",
  bodyLimit({ maxSize: 604096, onError: (c) => c.body(null, 413) }),
  async (c) => {
    c.header("Cache-Control", "private, no-store");
    const config = configuration(c.env);
    if (!config) return c.body(null, 503);
    const { choirId, scoreId } = c.req.param();
    const { access } = await resolveContextChoirReadAccess(c, choirId);
    if (access.kind !== "membership" || !supportsMusicXml(c)) return c.body(null, 403);
    const user = access.membership.userId;
    const limited = await limitDriveMutation(c, user, "assistant", 10);
    if (limited) return limited;
    const input = selection.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.body(null, 400);
    const { page, version, measures, image, question } = input.data;
    if (
      (!question && (measures || image)) ||
      (question && !measures && !image) ||
      (measures && new Set(measures).size !== measures.length)
    )
      return c.body(null, 400);
    const row = await c.env.DB.prepare(
      `SELECT a.id, f.object_key, f.size_bytes, f.etag
      FROM scores s JOIN score_versions v ON v.id=s.current_version_id AND v.score_id=s.id AND v.choir_id=s.choir_id
      LEFT JOIN score_attachments a ON a.score_id=s.id AND a.choir_id=s.choir_id
        AND a.source_pdf_version_id=v.id AND a.kind='musicxml' AND a.trashed_at IS NULL AND a.purged_at IS NULL
      LEFT JOIN score_attachment_files f ON f.id=a.current_file_id AND f.attachment_id=a.id
        AND f.choir_id=s.choir_id AND f.state='ready' AND f.purged_at IS NULL
      WHERE s.choir_id=? AND s.id=? AND s.trashed_at IS NULL AND s.purged_at IS NULL
        AND v.id=? AND v.state='ready' AND v.page_count>=?
      ORDER BY a.source='generated' DESC, a.updated_at DESC LIMIT 1`,
    )
      .bind(choirId, scoreId, version, page)
      .first<{ id: string | null; object_key: string | null; size_bytes: number; etag: string }>();
    if (!row) return c.body(null, 403);
    let info: Evidence = { source: "pdf", reason: "absent" };
    if (row.id) {
      if (!row.object_key || !row.etag) return c.body(null, 403);
      info = { source: "pdf", reason: "parse" };
      if (row.size_bytes <= 262144) {
        const object = await c.env.SCORES_BUCKET.get(row.object_key);
        if (!object || object.size !== row.size_bytes || ![object.etag, object.httpEtag].includes(row.etag))
          return c.body(null, 403);
        const bytes = new Uint8Array(await object.arrayBuffer());
        try {
          const parts = parseScore(bytes);
          if (!question) return c.json({ source: "xml" });
          if (!measures) return c.body(null, 409);
          const bars = measures.map((n) => extract(parts, n));
          if (bars.some((b) => !b)) return c.body(null, 422);
          if (image) return c.body(null, 409);
          info = { source: "xml", bars: bars.filter((b) => b !== null) };
        } catch {
          // Only parsing errors can trigger a new, explicitly confirmed image request.
          if (question && !image) return c.body(null, 415);
        }
      }
    }
    if (!question) return c.json(info);
    if (info.source === "pdf" && !image) return c.body(null, 409);
    if (image && !validCrop(image)) return c.body(null, 400);
    // A short per-account lease across isolates. Never remove a newer request's lease.
    const lock = await hashRateLimitIdentity("assistant-busy:" + user, c.env.INVITE_SECRET);
    const now = Date.now(),
      expires = now + 45000;
    const lease = await c.env.DB.prepare(
      `INSERT INTO rate_limits (key,count,window_expires_at) VALUES (?,1,?)
      ON CONFLICT(key) DO UPDATE SET window_expires_at=excluded.window_expires_at
      WHERE rate_limits.window_expires_at<=?`,
    )
      .bind(lock, expires, now)
      .run();
    if (!lease.meta.changes) return c.body(null, 429);
    try {
      const exhausted = await limitDriveMutation(c, "global", "assistant-budget", config.daily, 86400000);
      if (exhausted) return exhausted;
      const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(35000)]);
      const answer = await analyze(config, question, info, image, signal);
      return c.json({ answer, info });
    } catch {
      return c.body(null, 502);
    } finally {
      await c.env.DB.prepare("DELETE FROM rate_limits WHERE key=? AND window_expires_at=?")
        .bind(lock, expires)
        .run();
    }
  },
);

// Only small baseline/progressive JPEGs. Treat the client crop as untrusted visual evidence.
function validCrop(url: string) {
  try {
    const bytes = atob(url.slice(23));
    if (!bytes.endsWith("\xff\xd9")) return false;
    const word = (i: number) => bytes.charCodeAt(i) * 256 + bytes.charCodeAt(i + 1);
    for (let i = 2; i + 9 < bytes.length && bytes.charCodeAt(i) === 255;) {
      const marker = bytes.charCodeAt(i + 1),
        size = word(i + 2);
      if (size < 2 || i + 2 + size > bytes.length) return false;
      if (marker === 192 || marker === 194) return word(i + 5) <= 512 && word(i + 7) <= 1280;
      i += 2 + size;
    }
  } catch {
    return false;
  }
  return false;
}
