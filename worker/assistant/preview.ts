import type { Env } from "../env";

// Reuse the product roster. Never choose an arbitrary admin if it expands.
export const soleAdmin = `EXISTS(SELECT 1 FROM product_administrators WHERE user_id=?1)
  AND (SELECT count(*) FROM product_administrators)=1`;

export async function assistantPreview(env: Env, user: string) {
  return env.ASSISTANT_ENABLED === "1" && !!(await env.DB.prepare(
    `SELECT 1 WHERE ${soleAdmin} AND NOT EXISTS(SELECT 1 FROM user_lifecycle WHERE user_id=?1)`,
  ).bind(user).first());
}

// Called only after checking preview access. Consent never follows a role change.
export function qualityBucket(env: Env, user: string) {
  if (user === env.ASSISTANT_QUALITY_USER) return env.ASSISTANT_QUALITY;
}
