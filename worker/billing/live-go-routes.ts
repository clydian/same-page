import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { drivePaidPlans } from "../../src/shared/drive-paid-plans";
import { resolveContextPrincipal } from "../auth/context-principal";
import type { AppEnvironment, Env } from "../env";
import { requireDriveOwner } from "../permissions/access";
import { limitDriveMutation } from "../security/drive-rate-limit";
import {
  createLiveGoTransaction, liveGoCatalogMatches, liveGoRenewalCanceled, liveGoSettings, liveGoTransaction,
  liveGoTransactionMatches, readLiveGoTransaction, type LiveGoSettings,
} from "./paddle-live-go";
import { verifyPaddleSignature } from "./paddle-signature";

export const paddleLiveGoRoutes = new Hono<AppEnvironment>();
const checkoutPath = "/choirs/:choirId/billing/live-go-beta";
const storageBytes = drivePaidPlans.go.storageGb * 1024 ** 3;
const memberLimit = drivePaidPlans.go.members;
const canIncreaseQuota = "(c.storage_limit_bytes < ? OR c.score_limit IS NOT NULL OR c.member_limit < ?)";
const activeOwner = `EXISTS (SELECT 1 FROM membership_capabilities m JOIN choirs c ON c.id = m.choir_id
  WHERE m.id = u.owner_membership_id AND m.user_id = u.owner_user_id AND m.choir_id = u.drive_id
    AND m.is_owner = 1 AND c.is_preview_entry = 0 AND c.purged_at IS NULL)`;
const configuredOffer = `u.drive_id = ? AND u.owner_user_id = ? AND u.price_id = ?
  AND u.discount_id = ? AND u.currency_code = ? AND u.unit_amount = ? AND u.tax_mode = ?`;

function offerBindings(settings: LiveGoSettings) {
  return [settings.driveId, settings.ownerUserId, settings.priceId, settings.discountId,
    settings.currency, settings.amount, settings.taxMode] as const;
}

type Reservation = {
  id: string;
  state: "creating" | "ready" | "active" | "review";
  transaction_id: string | null;
  subscription_id: string | null;
};

function readReservation(db: D1Database, settings: LiveGoSettings) {
  return db.prepare(`SELECT u.id, u.state, u.transaction_id, u.subscription_id
    FROM paddle_live_go_beta_upgrades u WHERE ${configuredOffer} AND ${activeOwner}`)
    .bind(...offerBindings(settings)).first<Reservation>();
}

export async function liveGoStatus(env: Env, requestUrl: string, driveId: string, ownerId: string, userId: string) {
  const settings = liveGoSettings(env, requestUrl);
  if (!settings || settings.driveId !== driveId || settings.ownerUserId !== userId) return undefined;
  const existing = await readReservation(env.DB, settings);
  if (existing) return existing.state;
  const eligible = await env.DB.prepare(`SELECT 1 FROM choirs c WHERE c.id = ? AND c.owner_membership_id = ?
    AND c.is_preview_entry = 0 AND c.purged_at IS NULL AND ${canIncreaseQuota}
    AND NOT EXISTS (SELECT 1 FROM paddle_live_go_beta_upgrades WHERE drive_id = c.id OR discount_id = ?)`)
    .bind(driveId, ownerId, storageBytes, memberLimit, settings.discountId).first();
  return eligible ? "eligible" as const : undefined;
}

async function authorizedBeta(context: Context<AppEnvironment>, driveId: string) {
  context.header("Cache-Control", "no-store");
  const settings = liveGoSettings(context.env, context.req.url);
  if (!settings || settings.driveId !== driveId ||
    context.req.header("x-same-page-owner-user-id") !== settings.ownerUserId) return null;
  const principal = await resolveContextPrincipal(context);
  if (principal?.kind !== "user" || principal.userId !== settings.ownerUserId) return null;
  const owner = await requireDriveOwner(context.env.DB, principal, driveId, settings.ownerUserId);
  return { settings, owner };
}

const validCheckout = (result: Awaited<ReturnType<typeof readLiveGoTransaction>>, settings: LiveGoSettings, intent: string, id: string) =>
  result.success && result.data.data.id === id && ["draft", "ready"].includes(result.data.data.status) &&
  result.data.data.subscription_id === null && liveGoTransactionMatches(result.data.data, settings, intent);

paddleLiveGoRoutes.post(checkoutPath, bodyLimit({ maxSize: 512 }), async context => {
  const driveId = context.req.param("choirId");
  const access = await authorizedBeta(context, driveId);
  if (!access) return context.json({ error: "not_found" }, 404);
  const { settings, owner } = access;
  const { DB } = context.env;
  const limited = await limitDriveMutation(context, owner.userId, "paddle-live-go-beta", 6);
  if (limited) return limited;
  const reservation = await readReservation(DB, settings);
  if (reservation) {
    if (reservation.state !== "ready" || !reservation.transaction_id) return context.json({ error: "beta_checkout_pending" }, 409);
    const verified = await readLiveGoTransaction(settings, reservation.transaction_id).catch(() => null);
    if (!verified || !validCheckout(verified, settings, reservation.id, reservation.transaction_id) ||
      (await readReservation(DB, settings))?.state !== "ready") {
      return context.json({ error: "beta_checkout_unavailable" }, 409);
    }
    return context.json({ transactionId: reservation.transaction_id, clientToken: settings.clientToken });
  }
  if (!await liveGoCatalogMatches(settings).catch(() => false)) return context.json({ error: "beta_catalog_unavailable" }, 502);

  const intent = crypto.randomUUID();
  const inserted = await DB.prepare(`INSERT INTO paddle_live_go_beta_upgrades
    (id, drive_id, owner_membership_id, owner_user_id, price_id, discount_id, currency_code, unit_amount, tax_mode,
      storage_bytes, member_limit, state, created_at)
    SELECT ?, c.id, m.id, m.user_id, ?, ?, ?, ?, ?, ?, ?, 'creating', ? FROM choirs c
    JOIN membership_capabilities m ON m.id = c.owner_membership_id AND m.choir_id = c.id
    WHERE c.id = ? AND m.id = ? AND m.user_id = ? AND m.is_owner = 1 AND c.is_preview_entry = 0
    AND c.purged_at IS NULL AND ${canIncreaseQuota}
    ON CONFLICT DO NOTHING`)
    .bind(intent, settings.priceId, settings.discountId, settings.currency, settings.amount, settings.taxMode,
      storageBytes, memberLimit, Date.now(), driveId, owner.id, owner.userId, storageBytes, memberLimit).run();
  if (!inserted.meta.changes) return context.json({ error: "beta_checkout_pending" }, 409);

  // Without a confirmed creation result, keep the one reservation for operator reconciliation.
  const transaction = await createLiveGoTransaction(settings, intent).catch(() => null);
  if (!transaction) return context.json({ error: "beta_checkout_unconfirmed" }, 502);
  const ready = validCheckout(transaction.checkout, settings, intent, transaction.id);
  const recorded = await DB.prepare(`UPDATE paddle_live_go_beta_upgrades AS u SET transaction_id = ?,
    state = CASE WHEN ? = 1 AND ${activeOwner} THEN 'ready' ELSE 'review' END
    WHERE id = ? AND state = 'creating' RETURNING state`)
    .bind(transaction.id, Number(ready), intent).first<{ state: Reservation["state"] }>();
  if (recorded?.state !== "ready") return context.json({ error: "beta_checkout_unconfirmed" }, 502);
  return context.json({ transactionId: transaction.id, clientToken: settings.clientToken }, 201);
});

paddleLiveGoRoutes.get(`${checkoutPath}/renewal`, async context => {
  const access = await authorizedBeta(context, context.req.param("choirId"));
  if (!access) return context.json({ error: "not_found" }, 404);
  const { settings, owner } = access;
  const limited = await limitDriveMutation(context, owner.userId, "paddle-live-go-renewal", 6);
  if (limited) return limited;
  const reservation = await readReservation(context.env.DB, settings);
  if (reservation?.state !== "active" || !reservation.subscription_id) return context.json({ error: "not_found" }, 404);
  const canceled = await liveGoRenewalCanceled(settings, reservation.subscription_id).catch(() => null);
  if (canceled === null) return context.json({ error: "beta_subscription_unavailable" }, 502);
  return context.json({ canceled });
});

const notification = z.object({
  event_type: z.string(),
  data: z.object({ custom_data: z.object({ samepage_live_go_beta: z.string().optional() }).nullish() }).passthrough().optional(),
});

paddleLiveGoRoutes.post("/billing/paddle/live-go-beta-webhook", bodyLimit({ maxSize: 64 * 1024 }), async context => {
  const settings = liveGoSettings(context.env, context.req.url);
  if (!settings) return context.json({ error: "not_found" }, 404);
  const signature = context.req.header("Paddle-Signature");
  if (!signature) return context.json({ error: "invalid_signature" }, 403);
  const raw = await context.req.arrayBuffer();
  if (!await verifyPaddleSignature(raw, signature, settings.webhookSecret)) return context.json({ error: "invalid_signature" }, 403);
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder().decode(raw)); }
  catch { return context.json({ error: "invalid_request" }, 400); }
  const event = notification.safeParse(payload);
  if (!event.success) return context.json({ error: "invalid_request" }, 400);
  const intent = event.data.data?.custom_data?.samepage_live_go_beta;
  if (event.data.event_type !== "transaction.completed" || !intent) return context.json({ accepted: true });

  const reservation = await readReservation(context.env.DB, settings);
  if (reservation?.state !== "ready" || reservation.id !== intent || !reservation.transaction_id) {
    return context.json({ accepted: true });
  }
  const reported = liveGoTransaction.safeParse(event.data.data);
  if (!reported.success || reported.data.id !== reservation.transaction_id ||
    reported.data.status !== "completed" || !reported.data.subscription_id ||
    !liveGoTransactionMatches(reported.data, settings, intent)) {
    return context.json({ error: "invalid_beta_transaction" }, 409);
  }
  const provider = await readLiveGoTransaction(settings, reservation.transaction_id).catch(() => null);
  if (!provider?.success || provider.data.data.id !== reported.data.id ||
    provider.data.data.status !== "completed" || provider.data.data.subscription_id !== reported.data.subscription_id ||
    !liveGoTransactionMatches(provider.data.data, settings, intent)) {
    return context.json({ error: "unverified_beta_transaction" }, 502);
  }

  // Recheck ownership and the bound configuration in the same write as the quota trigger.
  await context.env.DB.prepare(`UPDATE paddle_live_go_beta_upgrades AS u SET state = 'active',
    subscription_id = ?, completed_at = ?
    WHERE id = ? AND transaction_id = ? AND state = 'ready' AND ${configuredOffer} AND ${activeOwner}`)
    .bind(reported.data.subscription_id, Date.now(), intent, reservation.transaction_id, ...offerBindings(settings)).run();
  return context.json({ accepted: true });
});
