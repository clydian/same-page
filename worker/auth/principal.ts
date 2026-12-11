import { getSessionCookie } from "better-auth/cookies";

import { readGuestChoir, type ChoirEntry } from "../choirs/admission";
import { AuthorizationError } from "./authorization";
import { createAuth } from "./create-auth";
import type { Env, WaitUntilContext } from "../env";
import {
  type GuestSession,
  verifyGuestSessionToken,
} from "../security/guest-session";

export type Principal =
  | {
      kind: "user";
      userId: string;
    }
  | {
      kind: "guest";
      choirId: string;
      guestSessionVersion: number;
    };

export async function resolvePrincipal(options: {
  request: Request;
  env: Env;
  executionContext: WaitUntilContext;
  guestToken?: string;
  loadAuthSession?: () => Promise<{ user: { id: string } } | null>;
}): Promise<Principal | null> {
  const candidates = await resolvePrincipalCandidates(options);
  if (candidates.user) return candidates.user;
  return guestPrincipal(await readGuestSessionChoir(options.env.DB, candidates.guest));
}

export async function resolvePrincipalCandidates(options: {
  request: Request;
  env: Env;
  executionContext: WaitUntilContext;
  guestToken?: string;
  loadAuthSession?: () => Promise<{ user: { id: string } } | null>;
}) {
  const authentication = getSessionCookie(options.request.headers)
    ? options.loadAuthSession?.() ??
      createAuth(options.env, options.executionContext).api.getSession({
        headers: options.request.headers,
        // Without a response channel, authorization must not consume renewal.
        query: { disableRefresh: true },
      })
    : Promise.resolve(null);
  const guest = options.guestToken
    ? verifyGuestSessionToken(options.guestToken, options.env.INVITE_SECRET)
    : Promise.resolve(null);
  const [session, guestClaims] = await Promise.all([authentication, guest]);
  if (session?.user.id && await options.env.DB.prepare("SELECT user_id FROM user_lifecycle WHERE user_id = ?").bind(session.user.id).first()) {
    throw new AuthorizationError();
  }
  return {
    user: session?.user.id
      ? { kind: "user" as const, userId: session.user.id }
      : null,
    guest: guestClaims,
  };
}

type GuestSessionOptions = {
  env: Env;
  guestToken?: string;
};

export async function resolveGuestSessionChoir(options: GuestSessionOptions) {
  if (!options.guestToken) {
    return null;
  }

  const claims = await verifyGuestSessionToken(
    options.guestToken,
    options.env.INVITE_SECRET,
  );
  return readGuestSessionChoir(options.env.DB, claims);
}

export async function resolveGuestPrincipal(options: GuestSessionOptions) {
  return guestPrincipal(await resolveGuestSessionChoir(options));
}

function readGuestSessionChoir(db: D1Database, claims: GuestSession | null) {
  return claims ? readGuestChoir(db, claims) : null;
}

function guestPrincipal(choir: ChoirEntry | null): Extract<Principal, { kind: "guest" }> | null {
  if (!choir) {
    return null;
  }

  return {
    kind: "guest",
    choirId: choir.id,
    guestSessionVersion: choir.guestSessionVersion,
  };
}
