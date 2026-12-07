import { createInstallHandoff, verifyInstallHandoff } from "../security/install-handoff";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

import {
  guestSessionRequestSchema,
  joinCodeSchema,
  joinChoirRequestSchema,
  joinCurrentGuestRequestSchema,
} from "../../src/shared/choirs";
import { operationPredicate, requireOperation } from "../permissions/access";
import {
  resolveContextGuestPrincipal,
  resolveContextPrincipal,
} from "../auth/context-principal";
import type { AppEnvironment } from "../env";
import { measureServerTiming } from "../performance/server-timing";
import {
  createGuestSessionToken,
  verifyGuestSessionToken,
  GUEST_SESSION_COOKIE,
  GUEST_SESSION_SECONDS,
} from "../security/guest-session";
import {
  generateJoinCode,
  hashJoinCode,
} from "../security/join-code";
import {
  consumeRateLimit,
  hashRateLimitIdentity,
} from "../security/rate-limit";
import { findAdmissibleChoir, readGuestChoir, readOpenChoir, readPreviewChoir, type ChoirEntry } from "./admission";
import { decryptJoinCode, encryptJoinCode } from "../security/join-code-storage";

export const choirRoutes = new Hono<AppEnvironment>();

choirRoutes.post("/guest/session", async (context) => {
  const parsed = guestSessionRequestSchema.safeParse(
    await context.req.json().catch(() => null),
  );
  if (!parsed.success) {
    return admissionDenied(context);
  }
  if (parsed.data.admission === "invite") {
    const limited = await enforceInviteRateLimit(context);
    if (limited) {
      return limited;
    }
  }

  const choir = await findAdmissibleChoir({
    db: context.env.DB,
    inviteSecret: context.env.INVITE_SECRET,
    request: parsed.data,
  });
  if (!choir) {
    return admissionDenied(context);
  }

  const expiresAt = Date.now() + GUEST_SESSION_SECONDS * 1000;
  const token = await createGuestSessionToken(
    {
      choirId: choir.id,
      guestSessionVersion: choir.guestSessionVersion,
      expiresAt,
    },
    context.env.INVITE_SECRET,
  );
  setCookie(context, GUEST_SESSION_COOKIE, token, {
    httpOnly: true,
    secure: new URL(context.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    maxAge: GUEST_SESSION_SECONDS,
  });

  return context.json({
    choir: serializeChoir(choir),
    entryKind: choir.isPreviewEntry ? "preview" : "admission",
  });
});

// A short-lived, guest-only bridge. Never expose the session cookie or join code.
choirRoutes.post("/guest/install-handoff", async (context) => {
  context.header("Cache-Control", "no-store");
  const principal = await resolveContextGuestPrincipal(context);
  const body = await context.req.json<{ choirId?: string }>().catch(() => null);
  if (!principal || body?.choirId !== principal.choirId) return context.json({ error: "unauthorized" }, 401);
  const claims = await verifyGuestSessionToken(getCookie(context, GUEST_SESSION_COOKIE) ?? "", context.env.INVITE_SECRET);
  if (!claims) return context.json({ error: "unauthorized" }, 401);
  return context.json({ token: await createInstallHandoff(claims, context.env.INVITE_SECRET) });
});

choirRoutes.post("/guest/install-handoff/redeem", async (context) => {
  context.header("Cache-Control", "no-store");
  const body = await context.req.json<{ token?: unknown }>().catch(() => null);
  const claims = typeof body?.token === "string" ? await verifyInstallHandoff(body.token, context.env.INVITE_SECRET) : null;
  if (!claims) return context.json({ error: "expired" }, 401);
  const choir = await readGuestChoir(context.env.DB, claims);
  if (!choir) return context.json({ error: "expired" }, 401);
  setCookie(context, GUEST_SESSION_COOKIE, await createGuestSessionToken(claims, context.env.INVITE_SECRET), {
    httpOnly: true, secure: new URL(context.req.url).protocol === "https:", sameSite: "Lax", path: "/",
    maxAge: Math.max(1, Math.floor((claims.expiresAt - Date.now()) / 1000)),
  });
  return context.json({ choir: serializeChoir(choir), entryKind: choir.isPreviewEntry ? "preview" : "admission" });
});

choirRoutes.get("/guest/preview-choir", async (context) => {
  const choir = await readPreviewChoir(context.env.DB);
  if (!choir) return context.json({ error: "not_found" }, 404);
  return context.json({ choir: serializeChoir(choir) });
});

choirRoutes.get("/guest/choirs/:choirId", async (context) => {
  const choir = await readOpenChoir(context.env.DB, context.req.param("choirId"));

  if (!choir) {
    return context.json({ error: "not_found" }, 404);
  }
  return context.json({
    choir: serializeChoir(choir),
    entryKind: choir.isPreviewEntry ? "preview" : "admission",
  });
});

choirRoutes.get("/guest/session", async (context) => {
  context.header("Cache-Control", "no-store");
  const principal = await resolveContextGuestPrincipal(context);
  if (!principal) {
    deleteCookie(context, GUEST_SESSION_COOKIE, { path: "/" });
    return context.json({ error: "unauthorized" }, 401);
  }

  const choir = await readGuestChoir(context.env.DB, principal);
  if (!choir) {
    deleteCookie(context, GUEST_SESSION_COOKIE, { path: "/" });
    return context.json({ error: "unauthorized" }, 401);
  }
  return context.json({
    choir: serializeChoir(choir),
    entryKind: choir.isPreviewEntry ? "preview" : "admission",
  });
});

choirRoutes.delete("/guest/session", (context) => {
  deleteCookie(context, GUEST_SESSION_COOKIE, { path: "/" });
  return context.body(null, 204);
});

choirRoutes.get("/choirs", async (context) => {
  const principal = await resolveContextPrincipal(context);
  if (!principal || principal.kind !== "user") {
    return context.json({ error: "unauthorized" }, 401);
  }

  const rows = await measureServerTiming(context, "d1", () =>
    context.env.DB.prepare(`SELECT m.id, m.display_name AS displayName, c.owner_membership_id = m.id AS isOwner,
        c.id AS choirId, c.name AS choirName, c.guest_admission_mode AS guestAdmissionMode
      FROM memberships m JOIN choirs c ON m.choir_id = c.id
      WHERE m.user_id = ? AND m.status = 'active' AND c.is_preview_entry = 0 AND c.purged_at IS NULL`)
      .bind(principal.userId).all<{
        id: string; displayName: string; isOwner: number; choirId: string; choirName: string;
        guestAdmissionMode: ChoirEntry["guestAdmissionMode"];
      }>());

  return context.json({
    memberships: rows.results.map((row) => ({
      id: row.id,
      displayName: row.displayName,
      isOwner: Boolean(row.isOwner),
      choir: {
        id: row.choirId,
        name: row.choirName,
        guestAdmissionMode: row.guestAdmissionMode,
      },
    })),
  });
});

choirRoutes.post("/choirs/join", async (context) => {
  const principal = await resolveContextPrincipal(context);
  if (!principal || principal.kind !== "user") {
    return context.json({ error: "unauthorized" }, 401);
  }

  const parsed = joinChoirRequestSchema.safeParse(
    await context.req.json().catch(() => null),
  );
  if (!parsed.success) {
    return admissionDenied(context);
  }
  if (parsed.data.admission === "invite") {
    const limited = await enforceInviteRateLimit(context);
    if (limited) {
      return limited;
    }
  }

  const choir = await findAdmissibleChoir({
    db: context.env.DB,
    inviteSecret: context.env.INVITE_SECRET,
    request: parsed.data,
  });
  if (!choir) {
    return admissionDenied(context);
  }

  return completeMembershipJoin(context, choir, principal.userId, parsed.data.displayName);
});

choirRoutes.get("/choirs/current-guest/join-state", async (context) => {
  const principal = await resolveContextPrincipal(context);
  if (!principal || principal.kind !== "user") {
    return context.json({ error: "unauthorized" }, 401);
  }
  const guest = await resolveContextGuestPrincipal(context);
  if (!guest) {
    return context.json({ error: "guest_session_required" }, 401);
  }

  const choir = await readGuestChoir(context.env.DB, guest);
  if (!choir) {
    return context.json({ error: "guest_session_required" }, 401);
  }
  if (choir.isPreviewEntry) {
    return context.json({ error: "preview_membership_not_available" }, 403);
  }

  const existing = await readJoinMembership(context.env.DB, choir.id, principal.userId);
  if (existing?.status === "removed") {
    return context.json({ error: "membership_requires_admin" }, 403);
  }
  return context.json({
    status: existing ? "joined" : "display-name-required",
    choir: serializeChoir(choir),
  });
});

choirRoutes.post("/choirs/join-current-guest", async (context) => {
  const principal = await resolveContextPrincipal(context);
  if (!principal || principal.kind !== "user") {
    return context.json({ error: "unauthorized" }, 401);
  }

  const guest = await resolveContextGuestPrincipal(context);
  if (!guest) {
    return context.json({ error: "guest_session_required" }, 401);
  }

  const parsed = joinCurrentGuestRequestSchema.safeParse(
    await context.req.json().catch(() => null),
  );
  if (!parsed.success) {
    return context.json({ error: "invalid_display_name" }, 400);
  }

  const choir = await readGuestChoir(context.env.DB, guest);
  if (!choir) {
    return context.json({ error: "guest_session_required" }, 401);
  }

  return completeMembershipJoin(context, choir, principal.userId, parsed.data.displayName, "guest-session");
});

function readJoinMembership(db: D1Database, choirId: string, userId: string) {
  return db.prepare("SELECT id, display_name AS displayName, status FROM memberships WHERE choir_id = ? AND user_id = ?")
    .bind(choirId, userId).first<{ id: string; displayName: string; status: "active" | "removed" }>();
}

async function completeMembershipJoin(
  context: Context<AppEnvironment>,
  choir: ChoirEntry,
  userId: string,
  displayName: string,
  source: "direct" | "guest-session" = "direct",
) {
  const { DB: db } = context.env;
  const existing = await readJoinMembership(db, choir.id, userId);
  if (existing?.status === "removed") {
    return context.json({ error: "membership_requires_admin" }, 403);
  }
  if (!existing && choir.isPreviewEntry) {
    return context.json({ error: "preview_membership_not_available" }, 403);
  }

  const membership = existing ?? { id: crypto.randomUUID(), displayName };
  if (!existing) {
    await db.prepare("INSERT INTO memberships (id, choir_id, user_id, display_name, status) VALUES (?, ?, ?, ?, 'active')")
      .bind(membership.id, choir.id, userId, displayName).run();
  }
  if (source === "guest-session") deleteCookie(context, GUEST_SESSION_COOKIE, { path: "/" });

  return context.json({ membership: serializeMembership(membership, choir) }, existing ? 200 : 201);
}

choirRoutes.get("/choirs/:choirId/join-code", async (context) => {
  const { DB: db } = context.env;
  const choirId = context.req.param("choirId");
  await requireOperation(db, await resolveContextPrincipal(context), choirId, "manageInvites");
  const choir = await db.prepare("SELECT guest_admission_mode AS guestAdmissionMode, join_code_ciphertext AS joinCodeCiphertext FROM choirs WHERE id = ?")
    .bind(choirId).first<{ guestAdmissionMode: ChoirEntry["guestAdmissionMode"]; joinCodeCiphertext: string | null }>();
  if (!choir || choir.guestAdmissionMode !== "invite") {
    return context.json({ error: "join_code_not_available" }, 409);
  }
  context.header("Cache-Control", "no-store");
  const joinCode = choir.joinCodeCiphertext
    ? await decryptJoinCode(choir.joinCodeCiphertext, choirId, context.env.INVITE_SECRET)
    : null;
  return context.json({ joinCode });
});

// Preserve an existing code whose original storage only retained its hash.
choirRoutes.put("/choirs/:choirId/join-code", async (context) => {
  const { DB: db } = context.env;
  const choirId = context.req.param("choirId");
  const actor = await requireOperation(db, await resolveContextPrincipal(context), choirId, "manageInvites");
  const body = await context.req.json().catch(() => null);
  const parsed = joinCodeSchema.safeParse(body?.joinCode);
  if (!parsed.success) return context.json({ error: "invalid_join_code" }, 400);
  const hash = await hashJoinCode(parsed.data, context.env.INVITE_SECRET);
  const ciphertext = await encryptJoinCode(parsed.data, choirId, context.env.INVITE_SECRET);
  const updated = await db.prepare(`UPDATE choirs SET join_code_ciphertext = ?
    WHERE id = ? AND guest_admission_mode = 'invite' AND purged_at IS NULL AND join_code_hash = ?
      AND ${operationPredicate("manageInvites")} RETURNING id`).bind(ciphertext, choirId, hash, actor.id).first();
  if (!updated) return context.json({ error: "join_code_mismatch" }, 409);
  context.header("Cache-Control", "no-store");
  return context.body(null, 204);
});

choirRoutes.post("/choirs/:choirId/join-code/rotate", async (context) => {
  const { DB: db } = context.env;
  const principal = await resolveContextPrincipal(context);
  const choirId = context.req.param("choirId");
  const actor = await requireOperation(db, principal, choirId, "manageInvites");
  const choir = await db.prepare("SELECT guest_admission_mode AS guestAdmissionMode FROM choirs WHERE id = ?")
    .bind(choirId).first<{ guestAdmissionMode: ChoirEntry["guestAdmissionMode"] }>();
  if (!choir) {
    return context.json({ error: "not_found" }, 404);
  }
  if (choir.guestAdmissionMode !== "invite") {
    return context.json({ error: "join_code_not_available" }, 409);
  }

  const joinCode = generateJoinCode();
  const joinCodeHash = await hashJoinCode(
    joinCode,
    context.env.INVITE_SECRET,
  );
  const ciphertext = await encryptJoinCode(joinCode, choirId, context.env.INVITE_SECRET);
  const updated = await db.prepare(`UPDATE choirs SET join_code_hash = ?, join_code_ciphertext = ?,
      guest_session_version = guest_session_version + 1
    WHERE id = ? AND ${operationPredicate("manageInvites")} RETURNING id`)
    .bind(joinCodeHash, ciphertext, choirId, actor.id).first();

  if (!updated) {
    return context.json({ error: "not_found" }, 404);
  }

  context.header("Cache-Control", "no-store");
  return context.json({ joinCode });
});

async function enforceInviteRateLimit(
  context: Context<AppEnvironment>,
) {
  const clientIdentity =
    context.req.header("CF-Connecting-IP") ?? "local-development";
  const key = await hashRateLimitIdentity(
    clientIdentity,
    context.env.INVITE_SECRET,
  );
  const result = await consumeRateLimit(context.env.DB, key, {
    maxAttempts: 10,
    windowMs: 60_000,
  });

  if (result.allowed) {
    return null;
  }

  context.header("Retry-After", String(result.retryAfterSeconds));
  return context.json({ error: "try_again_later" }, 429);
}

function admissionDenied(
  context: Context<AppEnvironment>,
) {
  return context.json({ error: "guest_admission_denied" }, 401);
}

function serializeMembership(
  membership: {
    id: string;
    displayName: string;
    isOwner?: boolean;
  },
  choir: ChoirEntry,
) {
  return {
    id: membership.id,
    displayName: membership.displayName,
    isOwner: membership.isOwner ?? false,
    choir: serializeChoir(choir),
  };
}

function serializeChoir(choir: ChoirEntry) {
  return {
    id: choir.id,
    name: choir.name,
    guestAdmissionMode: choir.guestAdmissionMode,
  };
}
