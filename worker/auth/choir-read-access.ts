import type { Context } from "hono";

import type { AppEnvironment } from "../env";
import { requireChoirReadForCandidates } from "./authorization";
import { measureServerTiming } from "../performance/server-timing";
import { resolveContextPrincipalCandidates } from "./context-principal";

export async function resolveContextChoirReadAccess(
  context: Context<AppEnvironment>,
  choirId: string,
) {
  const candidates = await resolveContextPrincipalCandidates(context);
  return measureServerTiming(context, "access", () =>
    requireChoirReadForCandidates(context.env.DB, choirId, candidates));
}
