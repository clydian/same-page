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

// A rehearsal can share one public IP. Bound total traffic independently of wrong guesses.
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
    return choir && "id" in choir ? { choir, request } : denied();
  }

  const identity = context.req.header("CF-Connecting-IP") ?? "local-development";
  const limited = (seconds: number) => {
    context.header("Retry-After", String(seconds));
    return context.json({ error: "try_again_later" }, 429);
  };
  const key = await hashRateLimitIdentity(identity, secret);
  const traffic = await consumeRateLimit(db, `invite:${key}`, { maxAttempts: 300, windowMs: 60_000 });
  if (!traffic.allowed) return limited(traffic.retryAfterSeconds);

  // The budget check, current invite and failed guess must share a transaction.
  // Otherwise simultaneous guesses could all observe the same remaining slot.
  const now = Date.now();
  const joinCodeHash = await hashJoinCode(request.joinCode, secret);
  const invite = `${selectEntry} AND join_code_hash = ? AND guest_admission_mode = 'invite'`;
  const [blocked, matches] = await db.batch<ChoirEntry | { window_expires_at: number }>([
    db.prepare("SELECT window_expires_at FROM rate_limits WHERE key = ? AND count >= 10 AND window_expires_at > ?")
      .bind(key, now),
    db.prepare(invite).bind(joinCodeHash),
    db.prepare(`INSERT INTO rate_limits (key, count, window_expires_at)
      SELECT ?, 1, ? WHERE NOT EXISTS (${invite})
      ON CONFLICT(key) DO UPDATE SET
        count = CASE WHEN window_expires_at <= ? THEN 1 ELSE count + 1 END,
        window_expires_at = CASE WHEN window_expires_at <= ? THEN excluded.window_expires_at ELSE window_expires_at END`)
      .bind(key, now + 60_000, joinCodeHash, now, now),
  ]);
  const limit = blocked.results[0];
  if (limit && "window_expires_at" in limit) return limited(Math.ceil((limit.window_expires_at - now) / 1000));
  const choir = matches.results[0];
  return choir && "id" in choir ? { choir, request } : denied();
}
