import { and, eq, isNull } from "drizzle-orm";

import type { Database } from "../db/database";
import { choirs, memberships } from "../db/schema";
import type { Principal } from "./principal";

export class AuthorizationError extends Error {
  readonly status = 403;

  constructor() {
    super("Forbidden");
  }
}

export async function requireChoirRead(
  database: Database,
  principal: Principal | null,
  choirId: string,
) {
  if (!principal) {
    throw new AuthorizationError();
  }

  const availableDrive = and(eq(choirs.id, choirId), isNull(choirs.purgedAt));
  if (principal.kind === "guest") {
    const available = await database.query.choirs.findFirst({ where: availableDrive, columns: { id: true } });
    if (!available || principal.choirId !== choirId) {
      throw new AuthorizationError();
    }
    return { kind: "guest" as const };
  }

  const access = await database.select({
    ownerMembershipId: choirs.ownerMembershipId,
    isPreviewEntry: choirs.isPreviewEntry,
    guestAdmissionMode: choirs.guestAdmissionMode,
    membership: memberships,
  }).from(choirs)
    .leftJoin(memberships, and(
      eq(memberships.choirId, choirs.id),
      eq(memberships.userId, principal.userId),
      eq(memberships.status, "active"),
    ))
    .where(availableDrive)
    .get();
  if (access?.membership) {
    return {
      kind: "membership" as const,
      membership: { ...access.membership, isOwner: access.ownerMembershipId === access.membership.id },
    };
  }
  if (access?.isPreviewEntry && access.guestAdmissionMode === "open") {
    return { kind: "preview" as const };
  }
  throw new AuthorizationError();
}
