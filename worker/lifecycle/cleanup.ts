import type { Env } from "../env";
export const RECOVERY_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

const expiredMemberships = `WITH expired_memberships AS MATERIALIZED (
  SELECT id, user_id, choir_id FROM memberships
  WHERE status = 'removed' AND removed_at <= ? AND removed_for_deletion_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM user_lifecycle WHERE user_id = memberships.user_id)
    AND NOT EXISTS (SELECT 1 FROM choirs WHERE id = memberships.choir_id AND is_preview_entry = 1)
  ORDER BY removed_at, id LIMIT 100
)`;
const expiredOwners = "SELECT user_id, choir_id FROM expired_memberships";

export async function cleanupLifecycles(env: Env, now = Date.now()) {
  const cutoff = now - RECOVERY_PERIOD_MS;
  await env.DB.prepare("DELETE FROM choirs WHERE purged_at IS NOT NULL AND purged_at <= ?").bind(cutoff).run();
  // Each conditional DELETE and its cascades are atomic, so restoration wins or
  // deletion wins; an earlier selection cannot authorize a later stale deletion.
  await env.DB.prepare(`DELETE FROM user WHERE id IN (
    SELECT user_id FROM user_lifecycle WHERE expires_at <= ? ORDER BY expires_at LIMIT 100
  )`).bind(now).run();
  // The first three deletes leave the eligible set intact. The batch prevents
  // a restoration from interleaving, and the last delete preserves attribution.
  await env.DB.batch([
    // Drive the layer lookup from one eligible row so an empty batch skips the scan.
    env.DB.prepare(`${expiredMemberships}
      DELETE FROM annotation_layers WHERE id IN (
        SELECT layer.id FROM (SELECT 1 FROM expired_memberships LIMIT 1)
        CROSS JOIN annotation_layers AS layer
        WHERE layer.kind = 'personal' AND (layer.owner_user_id, layer.choir_id) IN (${expiredOwners})
      )`).bind(cutoff),
    env.DB.prepare(`${expiredMemberships} DELETE FROM user_drive_layer_preferences
      WHERE (user_id, choir_id) IN (${expiredOwners})`).bind(cutoff),
    env.DB.prepare(`${expiredMemberships} DELETE FROM user_score_layer_preferences
      WHERE (user_id, choir_id) IN (${expiredOwners})`).bind(cutoff),
    env.DB.prepare(`${expiredMemberships} DELETE FROM memberships
      WHERE id IN (SELECT id FROM expired_memberships)`).bind(cutoff),
  ]);
  await env.DB.prepare("DELETE FROM verification WHERE expires_at <= ?").bind(now).run();
  await env.DB.prepare("DELETE FROM lifecycle_reauthentication WHERE expires_at <= ?").bind(now).run();
}
