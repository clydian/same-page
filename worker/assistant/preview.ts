import type { Env } from "../env";

export function assistantPreview(env: Env, user: string) {
  return env.ASSISTANT_ENABLED === "1" && !!user && user === env.ASSISTANT_PREVIEW_USER;
}

// A change of preview account must never transfer the previous tester's consent.
export function qualityBucket(env: Env, user: string) {
  if (assistantPreview(env, user) && user === env.ASSISTANT_QUALITY_USER) return env.ASSISTANT_QUALITY;
}
