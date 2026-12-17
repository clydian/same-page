import type { Context } from "hono";
import type { ZodType } from "zod";
import type { AppEnvironment } from "../env";
import { consumeRateLimit, hashRateLimitIdentity } from "../security/rate-limit";
import type { GuestAdmissionRequest } from "../../src/shared/choirs";
import type { GuestSession } from "../security/guest-session";
import { hashJoinCode } from "../security/join-code";

export type ChoirEntry = {
  id: string;
  name: string;
  guestAdmissionMode: "invite" | "open";
  guestSessionVersion: number;
  isPreviewEntry: number;
};

const selectEntry = `SELECT id, name, guest_admission_mode AS guestAdmissionMode,
  guest_session_version AS guestSessionVersion, is_preview_entry AS isPreviewEntry
  FROM choirs WHERE purged_at IS NULL`;

export function readOpenChoir(db: D1Database, choirId: string) {
  return db.prepare(`${selectEntry} AND id = ? AND guest_admission_mode = 'open'`).bind(choirId).first<ChoirEntry>();
}

export function readPreviewChoir(db: D1Database) {
  return db.prepare(`${selectEntry} AND is_preview_entry = 1 AND guest_admission_mode = 'open'`).first<ChoirEntry>();
}

export function readGuestChoir(db: D1Database, session: Pick<GuestSession, "choirId" | "guestSessionVersion">) {
  return db.prepare(`${selectEntry} AND id = ? AND guest_session_version = ?`)
    .bind(session.choirId, session.guestSessionVersion).first<ChoirEntry>();
}

// Guest sessions and membership joins share one invite budget, before code lookup.
export async function resolveAdmission<T extends GuestAdmissionRequest>(
  context: Context<AppEnvironment>,
  schema: ZodType<T>,
) {
  const denied = () => context.json({ error: "guest_admission_denied" }, 401);
  const parsed = schema.safeParse(await context.req.json().catch(() => null));
  if (!parsed.success) return denied();

  const request = parsed.data;
  const { DB: db, INVITE_SECRET: secret } = context.env;
  if (request.admission === "open") {
    const choir = await readOpenChoir(db, request.choirId);
    return choir ? { choir, request } : denied();
  }

  const identity = context.req.header("CF-Connecting-IP") ?? "local-development";
  const key = await hashRateLimitIdentity(identity, secret);
  const limit = await consumeRateLimit(db, key, { maxAttempts: 10, windowMs: 60_000 });
  if (!limit.allowed) {
    context.header("Retry-After", String(limit.retryAfterSeconds));
    return context.json({ error: "try_again_later" }, 429);
  }

  const joinCodeHash = await hashJoinCode(request.joinCode, secret);
  const choir = await db.prepare(`${selectEntry} AND join_code_hash = ? AND guest_admission_mode = 'invite'`)
    .bind(joinCodeHash).first<ChoirEntry>();
  return choir ? { choir, request } : denied();
}
