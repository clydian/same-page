import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { drivePaidPlanIds, drivePaidPlans } from "../../src/shared/drive-paid-plans";
import { resolveContextPrincipal } from "../auth/context-principal";
import type { AppEnvironment, Env } from "../env";
import { requireDriveOwner } from "../permissions/access";
import { limitDriveMutation } from "../security/drive-rate-limit";
import { isDefinitiveCheckoutRejection } from "./paddle-request";
import { completedSandboxTransaction, createSandboxTransaction, matchesSandboxPrice, paddleEvent, paddleSandboxSettings } from "./paddle-sandbox";
import { verifyPaddleSignature } from "./paddle-signature";

export const paddleSandboxRoutes = new Hono<AppEnvironment>();
const selection = z.object({ plan: z.enum(drivePaidPlanIds) }).strict();
const upgradePath = "/choirs/:choirId/billing/sandbox-upgrade";

export async function sandboxUpgradeStatus(env: Env, driveId: string, ownerId: string) {
  const settings = paddleSandboxSettings(env);
  if (!settings) return undefined;
  const status = await env.DB.prepare(`SELECT c.storage_limit_bytes, c.member_limit, c.score_limit,
    u.state, u.owner_membership_id, u.price_id FROM choirs c
    LEFT JOIN paddle_sandbox_upgrades u ON u.drive_id = c.id WHERE c.id = ? AND c.is_preview_entry = 0`)
    .bind(driveId).first<{ storage_limit_bytes: number; member_limit: number | null; score_limit: number | null;
      state: string | null; owner_membership_id: string | null; price_id: string | null }>();
  if (!status || (status.owner_membership_id && status.owner_membership_id !== ownerId)) return undefined;
  const selected = drivePaidPlanIds.find(id => settings.prices[id] === status.price_id);
  const offers = drivePaidPlanIds.filter(id => {
    const { storageGb, members } = drivePaidPlans[id];
    return status.storage_limit_bytes < storageGb * 1024 ** 3 || status.score_limit !== null ||
      (status.member_limit !== null && status.member_limit < members);
  });
  return status.state || offers.length > 0 ? { state: status.state ?? "eligible", selected, offers } : undefined;
}

paddleSandboxRoutes.post(upgradePath, bodyLimit({ maxSize: 2_048 }), async context => {
  const settings = paddleSandboxSettings(context.env);
  if (!settings) return context.json({ error: "not_found" }, 404);
  const driveId = context.req.param("choirId");
  const { DB } = context.env;
  const expectedUserId = context.req.header("x-same-page-owner-user-id");
  if (!expectedUserId) return context.json({ error: "invalid_request" }, 400);
  const owner = await requireDriveOwner(DB, await resolveContextPrincipal(context), driveId, expectedUserId);
  context.header("Cache-Control", "no-store");
  const parsed = selection.safeParse(await context.req.json().catch(() => null));
  if (!parsed.success) return context.json({ error: "invalid_request" }, 400);
  const { plan } = parsed.data;
  const { annualCny, members, storageGb } = drivePaidPlans[plan];
  const storageBytes = storageGb * 1024 ** 3;
  const price = settings.prices[plan];
  const amount = String(annualCny * 100);
  const existing = await DB.prepare(`SELECT price_id, state, transaction_id, owner_membership_id
    FROM paddle_sandbox_upgrades WHERE drive_id = ?`).bind(driveId)
    .first<{ price_id: string; state: string; transaction_id: string | null; owner_membership_id: string }>();
  if (existing) {
    if (existing.owner_membership_id !== owner.id || existing.price_id !== price || existing.state !== "ready" || !existing.transaction_id) {
      return context.json({ error: "sandbox_upgrade_in_progress" }, 409);
    }
    return context.json({ transactionId: existing.transaction_id, clientToken: settings.clientToken });
  }

  const limited = await limitDriveMutation(context, owner.userId, "paddle-sandbox-upgrade", 10);
  if (limited) return limited;
  const eligible = await DB.prepare(`SELECT 1 FROM choirs WHERE id = ? AND owner_membership_id = ?
    AND is_preview_entry = 0 AND purged_at IS NULL AND (storage_limit_bytes < ? OR score_limit IS NOT NULL OR member_limit < ?)`)
    .bind(driveId, owner.id, storageBytes, members).first();
  if (!eligible) return context.json({ error: "sandbox_upgrade_unavailable" }, 409);
  if (!await matchesSandboxPrice(settings.apiKey, price, amount).catch(() => false)) {
    return context.json({ error: "sandbox_price_unavailable" }, 502);
  }

  const intent = crypto.randomUUID();
  const inserted = await DB.prepare(`INSERT INTO paddle_sandbox_upgrades
    (id, drive_id, owner_membership_id, price_id, expected_total, storage_bytes, member_limit, state, created_at)
    SELECT ?, id, owner_membership_id, ?, ?, ?, ?, 'creating', ? FROM choirs
    WHERE id = ? AND owner_membership_id = ? AND is_preview_entry = 0 AND purged_at IS NULL
    AND (storage_limit_bytes < ? OR score_limit IS NOT NULL OR member_limit < ?)
    AND EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND is_owner = 1)
    ON CONFLICT(drive_id) DO NOTHING`).bind(intent, price, amount, storageBytes, members, Date.now(), driveId, owner.id, storageBytes, members, owner.id).run();
  if (!inserted.meta.changes) return context.json({ error: "sandbox_upgrade_in_progress" }, 409);

  // An unknown POST outcome can mean Paddle already created the transaction.
  // Hold the reservation for reconciliation instead of charging twice on retry.
  let transactionId: string;
  try { transactionId = await createSandboxTransaction(settings.apiKey, price, intent); }
  catch (error) {
    if (!isDefinitiveCheckoutRejection(error)) return context.json({ error: "sandbox_checkout_unconfirmed" }, 502);
    await DB.prepare("DELETE FROM paddle_sandbox_upgrades WHERE id = ? AND state = 'creating'").bind(intent).run();
    return context.json({ error: "sandbox_checkout_rejected" }, 502);
  }
  const recorded = await DB.prepare(`UPDATE paddle_sandbox_upgrades SET transaction_id = ?, state = 'ready' WHERE id = ?
    AND EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND is_owner = 1)`)
    .bind(transactionId, intent, owner.id).run();
  if (!recorded.meta.changes) return context.json({ error: "sandbox_checkout_unconfirmed" }, 409);
  return context.json({ transactionId, clientToken: settings.clientToken }, 201);
});

paddleSandboxRoutes.post("/billing/paddle/sandbox-webhook", bodyLimit({ maxSize: 64 * 1024 }), async context => {
  const settings = paddleSandboxSettings(context.env);
  if (!settings) return context.json({ error: "not_found" }, 404);
  const signature = context.req.header("Paddle-Signature");
  if (!signature) return context.json({ error: "invalid_signature" }, 403);
  const raw = await context.req.arrayBuffer();
  if (!await verifyPaddleSignature(raw, signature, settings.webhookSecret)) return context.json({ error: "invalid_signature" }, 403);
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder().decode(raw)); }
  catch { return context.json({ error: "invalid_request" }, 400); }
  const event = paddleEvent.safeParse(payload);
  if (!event.success) return context.json({ error: "invalid_request" }, 400);
  if (event.data.event_type !== "transaction.completed" || !event.data.data?.custom_data?.samepage_sandbox_upgrade) {
    return context.json({ accepted: true });
  }
  const parsed = completedSandboxTransaction.safeParse(payload);
  if (!parsed.success) return context.json({ error: "invalid_transaction" }, 400);
  const transaction = parsed.data.data;
  // Only the reserved transaction can settle an intent. Its state change and quota grant share one D1 write.
  await context.env.DB.prepare(`UPDATE paddle_sandbox_upgrades AS u SET subscription_id = ?, completed_at = ?,
    state = CASE WHEN price_id = ? AND expected_total = ? AND EXISTS (
      SELECT 1 FROM membership_capabilities m JOIN choirs c ON c.id = m.choir_id
      WHERE m.id = u.owner_membership_id AND m.choir_id = u.drive_id AND m.is_owner = 1 AND c.is_preview_entry = 0
    ) THEN 'active' ELSE 'review' END
    WHERE id = ? AND transaction_id = ? AND state = 'ready'`)
    .bind(transaction.subscription_id, Date.now(), transaction.items[0].price.id, transaction.details.totals.total,
      transaction.custom_data.samepage_sandbox_upgrade, transaction.id).run();
  return context.json({ accepted: true });
});
