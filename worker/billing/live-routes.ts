import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { drivePaidPlanIds, drivePaidPlans } from "../../src/shared/drive-paid-plans";
import { resolveContextPrincipal } from "../auth/context-principal";
import type { AppEnvironment } from "../env";
import { requireDriveOwner } from "../permissions/access";
import { limitDriveMutation } from "../security/drive-rate-limit";
import { reconcileLiveEntitlements } from "./live-entitlements";
import {
  cancelLiveCheckout, createLiveTransaction, eventReference, fullyRefunded, livePortal, livePriceMatches, liveSettings,
  matchesCheckout, matchesPayment, PaddleRequestError, readLiveCheckout, readLivePayment, readLiveSubscription, subscriptionId,
  transactionId, type LiveOffer, type LivePayment, type LiveSettings, type LiveSubscription,
} from "./paddle-live";
import { verifyPaddleSignature } from "./paddle-signature";

export const paddleLiveRoutes = new Hono<AppEnvironment>();
const checkoutPath = "/choirs/:choirId/billing/live-checkout";
const selection = z.object({ plan: z.enum(drivePaidPlanIds) }).strict();
const currentOwner = `EXISTS (SELECT 1 FROM membership_capabilities m JOIN choirs c ON c.id = m.choir_id
  WHERE m.id = s.owner_membership_id AND m.user_id = s.owner_user_id AND m.choir_id = s.drive_id
    AND m.is_owner = 1 AND c.is_preview_entry = 0 AND c.purged_at IS NULL)`;
type Plan = typeof drivePaidPlanIds[number];
type Account = {
  id: string;
  owner_membership_id: string;
  owner_user_id: string;
  plan_key: Plan;
  price_id: string;
  currency_code: string;
  unit_amount: string;
  tax_mode: LiveOffer["taxMode"];
  pricing_model: LiveOffer["pricingModel"] | null;
  settled_currency_code: string | null;
  checkout_transaction_id: string | null;
  subscription_id: string | null;
  customer_id: string | null;
  phase: "creating" | "ready" | "subscribed" | "closed" | "review";
  provider_state: LiveSubscription["status"] | null;
  cancel_at_end: number;
  entitled: number;
};

function offerFor(account: Account): LiveOffer {
  return {
    priceId: account.price_id, currency: account.currency_code, amount: account.unit_amount,
    taxMode: account.tax_mode, pricingModel: account.pricing_model ?? undefined,
  };
}

function visibleOffer(plan: Plan, { currency, amount, taxMode, pricingModel }: LiveOffer) {
  return { plan, currency, amount, taxMode, pricingModel };
}

function driveAccount(db: D1Database, drive: string) {
  return db.prepare("SELECT * FROM paddle_live_subscriptions WHERE drive_id = ? AND phase <> 'closed'").bind(drive).first<Account>();
}

export async function readDriveBilling(db: D1Database, settings: LiveSettings, driveId: string, actor: { id: string; userId: string | null; isOwner: boolean }) {
  const account = await driveAccount(db, driveId);
  if (account?.entitled) await db.batch(reconcileLiveEntitlements(db, { driveId }));
  if (account) {
    const row = account.entitled ? await driveAccount(db, driveId) ?? account : account;
    const ownsBilling = actor.isOwner && actor.userId === row.owner_user_id && actor.id === row.owner_membership_id;
    const plan = row.entitled ? row.plan_key : undefined;
    if (row.phase === "subscribed") return {
      plan,
      status: row.cancel_at_end ? "canceling" as const
        : row.provider_state === "past_due" || row.provider_state === "paused" ? row.provider_state
          : row.entitled ? "active" as const : "unpaid" as const,
      canManage: ownsBilling,
      offers: [],
    };
    if (!actor.isOwner) return undefined;
    const offer = offerFor(row);
    return {
      status: row.phase === "ready" && ownsBilling ? "ready" as const : "processing" as const,
      canManage: false,
      offers: row.phase === "ready" && ownsBilling
        ? [visibleOffer(row.plan_key, offer)] : [],
    };
  }
  if (!actor.isOwner) return undefined;
  const quota = await db.prepare(`SELECT storage_limit_bytes, score_limit, member_limit FROM choirs
    WHERE id = ? AND is_preview_entry = 0 AND purged_at IS NULL`).bind(driveId)
    .first<{ storage_limit_bytes: number; score_limit: number | null; member_limit: number | null }>();
  if (!quota) return undefined;
  const offers = drivePaidPlanIds.flatMap(plan => {
    const offer = settings.offers[plan];
    const limits = drivePaidPlans[plan];
    return offer && (quota.storage_limit_bytes < limits.storageGb * 1024 ** 3 || quota.score_limit !== null ||
      (quota.member_limit !== null && quota.member_limit < limits.members))
      ? [visibleOffer(plan, offer)] : [];
  });
  return offers.length > 0 ? { status: "available" as const, canManage: false, offers } : undefined;
}

async function authorized(context: Context<AppEnvironment>, driveId: string) {
  context.header("Cache-Control", "no-store");
  const settings = liveSettings(context.env, context.req.url, context.req.header("Origin"));
  if (!settings) return null;
  const userId = context.req.header("x-same-page-owner-user-id");
  if (!userId) return null;
  const owner = await requireDriveOwner(context.env.DB, await resolveContextPrincipal(context), driveId, userId);
  return { settings, owner };
}

paddleLiveRoutes.post(checkoutPath, bodyLimit({ maxSize: 512 }), async context => {
  const drive = context.req.param("choirId");
  const access = await authorized(context, drive);
  if (!access) return context.json({ error: "not_found" }, 404);
  const { settings, owner } = access;
  const parsed = selection.safeParse(await context.req.json().catch(() => null));
  if (!parsed.success) return context.json({ error: "invalid_request" }, 400);
  const { plan } = parsed.data;
  const limited = await limitDriveMutation(context, owner.userId, "paddle-live-checkout", 6);
  if (limited) return limited;
  const { DB } = context.env;
  const account = await driveAccount(DB, drive);
  if (account) {
    if (account.owner_membership_id !== owner.id || account.phase !== "ready" ||
      account.plan_key !== plan || !account.checkout_transaction_id) return context.json({ error: "checkout_in_progress" }, 409);
    const offer = offerFor(account);
    const existing = await readLiveCheckout(settings, account.checkout_transaction_id, offer).catch(() => null);
    const scopedCheckout = existing && matchesCheckout(existing, offer, account.id, account.checkout_transaction_id);
    if (existing && offer.pricingModel && !scopedCheckout) {
      await closeMismatchedRegionalCheckout(DB, settings, account, existing).catch(() => undefined);
    }
    const catalogMatches = !offer.pricingModel || scopedCheckout && await livePriceMatches(settings, offer).catch(() => false);
    const available = scopedCheckout && catalogMatches &&
      await DB.prepare(`SELECT 1 FROM paddle_live_subscriptions s WHERE id = ? AND phase = 'ready' AND ${currentOwner}`).bind(account.id).first();
    return available
      ? context.json({ transactionId: account.checkout_transaction_id, clientToken: settings.clientToken })
      : context.json({ error: "checkout_in_progress" }, 409);
  }
  const offer = settings.offers[plan];
  if (!offer) return context.json({ error: "not_found" }, 404);
  if (!await livePriceMatches(settings, offer).catch(() => false)) return context.json({ error: "live_catalog_unavailable" }, 502);

  const intent = crypto.randomUUID();
  const storage = drivePaidPlans[plan].storageGb * 1024 ** 3;
  const members = drivePaidPlans[plan].members;
  const inserted = await DB.prepare(`INSERT INTO paddle_live_subscriptions
    (id, drive_id, owner_membership_id, owner_user_id, plan_key, price_id, currency_code, unit_amount, tax_mode,
     pricing_model, storage_bytes, member_limit, phase, created_at)
    SELECT ?, c.id, m.id, m.user_id, ?, ?, ?, ?, ?, ?, ?, ?, 'creating', ? FROM choirs c
      JOIN membership_capabilities m ON m.id = c.owner_membership_id AND m.choir_id = c.id
    WHERE c.id = ? AND m.id = ? AND m.user_id = ? AND m.is_owner = 1 AND c.is_preview_entry = 0
      AND c.purged_at IS NULL AND (c.storage_limit_bytes < ? OR c.score_limit IS NOT NULL OR c.member_limit < ?)
    ON CONFLICT DO NOTHING`)
    .bind(intent, plan, offer.priceId, offer.currency, offer.amount, offer.taxMode, offer.pricingModel ?? null,
      storage, members, Date.now(), drive, owner.id, owner.userId, storage, members).run();
  if (!inserted.meta.changes) return context.json({ error: "checkout_in_progress" }, 409);

  let order;
  try { order = await createLiveTransaction(settings, offer, intent); }
  catch (error) {
    // Only a definitive rejection permits a new checkout. Reconcile an unknown POST result before trying again.
    if (error instanceof PaddleRequestError && [400, 401, 403, 404, 422].includes(error.status)) {
      await DB.prepare("UPDATE paddle_live_subscriptions SET phase = 'closed' WHERE id = ? AND phase = 'creating'").bind(intent).run();
    }
    return context.json({ error: "checkout_unconfirmed" }, 502);
  }
  const ready = matchesCheckout(order.data, offer, intent, order.id) && order.data.discount_id === null;
  const recorded = await DB.prepare(`UPDATE paddle_live_subscriptions AS s SET checkout_transaction_id = ?,
    phase = CASE WHEN ? = 1 AND ${currentOwner} THEN 'ready' ELSE 'review' END
    WHERE id = ? AND phase = 'creating' RETURNING phase`)
    .bind(order.id, Number(ready), intent).first<{ phase: Account["phase"] }>();
  return recorded?.phase === "ready"
    ? context.json({ transactionId: order.id, clientToken: settings.clientToken }, 201)
    : context.json({ error: "checkout_unconfirmed" }, 502);
});

paddleLiveRoutes.post(`${checkoutPath}/cancel`, async context => {
  const drive = context.req.param("choirId");
  const access = await authorized(context, drive);
  if (!access) return context.json({ error: "not_found" }, 404);
  const limited = await limitDriveMutation(context, access.owner.userId, "paddle-live-cancel", 6);
  if (limited) return limited;
  const account = await driveAccount(context.env.DB, drive);
  if (!account || account.phase !== "ready" || account.owner_membership_id !== access.owner.id || !account.checkout_transaction_id) {
    return context.json({ error: "checkout_not_pending" }, 409);
  }
  if (!await cancelLiveCheckout(access.settings, account.checkout_transaction_id).catch(() => false)) {
    return context.json({ error: "checkout_not_canceled" }, 409);
  }
  await context.env.DB.prepare("UPDATE paddle_live_subscriptions SET phase = 'closed' WHERE id = ? AND phase = 'ready'")
    .bind(account.id).run();
  return context.body(null, 204);
});

paddleLiveRoutes.post("/choirs/:choirId/billing/live-portal", async context => {
  const drive = context.req.param("choirId");
  const access = await authorized(context, drive);
  if (!access) return context.json({ error: "not_found" }, 404);
  const limited = await limitDriveMutation(context, access.owner.userId, "paddle-live-portal", 6);
  if (limited) return limited;
  const account = await driveAccount(context.env.DB, drive);
  if (!account?.subscription_id || !account.customer_id || account.owner_membership_id !== access.owner.id ||
    account.owner_user_id !== access.owner.userId || account.phase !== "subscribed") return context.json({ error: "not_found" }, 404);
  const url = await livePortal(access.settings, account.customer_id, account.subscription_id).catch(() => undefined);
  return url ? context.json({ url }) : context.json({ error: "portal_unavailable" }, 502);
});

function matchesSubscription(subscription: LiveSubscription, account: Account, customerId: string, settledCurrency?: string) {
  const expectedCurrency = account.pricing_model ? account.settled_currency_code ?? settledCurrency : account.currency_code;
  return subscription.customer_id === customerId && subscription.currency_code === expectedCurrency &&
    subscription.items.length === 1 && subscription.items[0].quantity === 1 &&
    subscription.items[0].price.id === account.price_id;
}

function recordSubscription(db: D1Database, account: Account, subscription: LiveSubscription) {
  const version = Date.parse(subscription.updated_at);
  const regionalCurrency = account.pricing_model ? subscription.currency_code : null;
  return db.prepare(`UPDATE paddle_live_subscriptions AS s SET
    subscription_id = ?, customer_id = ?, provider_state = ?, provider_updated_at = ?, cancel_at_end = ?,
    settled_currency_code = COALESCE(settled_currency_code, ?),
    phase = CASE WHEN ? = 'canceled' THEN 'closed'
      WHEN s.phase = 'ready' AND NOT (${currentOwner}) THEN 'review' ELSE 'subscribed' END
    WHERE id = ? AND phase IN ('ready', 'subscribed') AND
      (provider_updated_at IS NULL OR provider_updated_at <= ?)`)
    .bind(subscription.id, subscription.customer_id, subscription.status, version,
      Number(subscription.scheduled_change?.action === "cancel"), regionalCurrency, subscription.status, account.id, version);
}

function accountForSubscription(db: D1Database, id: string) {
  return db.prepare("SELECT * FROM paddle_live_subscriptions WHERE subscription_id = ? AND phase = 'subscribed'")
    .bind(id).first<Account>();
}

function recordPayment(db: D1Database, account: Account, payment: LivePayment, period: NonNullable<LivePayment["billing_period"]>) {
  const version = (payment.adjustments ?? []).reduce((latest, adjustment) => Math.max(latest, Date.parse(adjustment.updated_at)),
    Date.parse(payment.updated_at));
  return db.prepare(`INSERT INTO paddle_live_payments
    (transaction_id, account_id, starts_at, ends_at, discount_id, total, refunded, provider_updated_at)
    SELECT ?, id, ?, ?, ?, ?, ?, ? FROM paddle_live_subscriptions
    WHERE id = ? AND subscription_id = ? AND phase IN ('subscribed', 'closed')
    ON CONFLICT(transaction_id) DO UPDATE SET refunded = excluded.refunded, provider_updated_at = excluded.provider_updated_at
    WHERE account_id = excluded.account_id AND provider_updated_at < excluded.provider_updated_at`)
    .bind(payment.id, Date.parse(period.starts_at), Date.parse(period.ends_at), payment.discount_id,
      payment.details.totals.total, Number(fullyRefunded(payment)), version, account.id, payment.subscription_id);
}

async function settlePayment(db: D1Database, settings: LiveSettings, id: string, eventSubscription?: string | null) {
  const initial = await db.prepare(`SELECT * FROM paddle_live_subscriptions
    WHERE checkout_transaction_id = ? AND phase IN ('ready', 'subscribed')`).bind(id).first<Account>();
  const linked = initial ?? (eventSubscription ? await accountForSubscription(db, eventSubscription) : null) ??
    await db.prepare(`SELECT s.* FROM paddle_live_payments p JOIN paddle_live_subscriptions s ON s.id = p.account_id
      WHERE p.transaction_id = ?`).bind(id).first<Account>();
  if (!linked) return;
  const offer = offerFor(linked);
  const payment = await readLivePayment(settings, id, offer);
  const isInitial = id === linked.checkout_transaction_id;
  if (payment.id !== id || !matchesPayment(payment, offer) ||
    payment.custom_data?.samepage_live_checkout !== linked.id ||
    (linked.settled_currency_code && linked.settled_currency_code !== payment.currency_code) ||
    (isInitial ? payment.origin !== "api" :
      payment.origin !== "subscription_recurring" || payment.subscription_id !== linked.subscription_id)) {
    throw new Error("live_payment_mismatch");
  }
  const subscription = await readLiveSubscription(settings, payment.subscription_id);
  if (!matchesSubscription(subscription, linked, payment.customer_id, payment.currency_code) ||
    (linked.customer_id && linked.customer_id !== payment.customer_id) ||
    (linked.subscription_id && linked.subscription_id !== payment.subscription_id)) throw new Error("live_subscription_mismatch");
  const current = subscription.current_billing_period;
  const firstPeriod = isInitial && current && subscription.first_billed_at &&
    Math.abs(Date.parse(current.starts_at) - Date.parse(subscription.first_billed_at)) < 5 * 60_000 ? current : null;
  const period = payment.billing_period ?? firstPeriod;
  if (!period || Date.parse(period.ends_at) <= Date.parse(period.starts_at)) throw new Error("invalid_live_billing_period");
  await db.batch([
    recordSubscription(db, linked, subscription),
    recordPayment(db, linked, payment, period),
    ...reconcileLiveEntitlements(db, { accountId: linked.id }),
  ]);
}

async function reconcileSubscription(db: D1Database, settings: LiveSettings, id: string) {
  const linked = await accountForSubscription(db, id);
  if (!linked || !linked.customer_id) return;
  const subscription = await readLiveSubscription(settings, id);
  if (subscription.customer_id !== linked.customer_id ||
    (subscription.status !== "canceled" && !matchesSubscription(subscription, linked, linked.customer_id))) {
    throw new Error("live_subscription_mismatch");
  }
  await db.batch([recordSubscription(db, linked, subscription), ...reconcileLiveEntitlements(db, { accountId: linked.id })]);
}

async function closeMismatchedRegionalCheckout(
  db: D1Database, settings: LiveSettings, account: Account, checkout: Awaited<ReturnType<typeof readLiveCheckout>>,
) {
  if (checkout.id !== account.checkout_transaction_id || checkout.origin !== "api") return;
  if (checkout.status !== "canceled") {
    if (checkout.status !== "ready" || !checkout.address || checkout.address.id !== checkout.address_id) return;
    if (matchesCheckout(checkout, offerFor(account), account.id, checkout.id)) return;
    if (!await cancelLiveCheckout(settings, checkout.id)) throw new Error("stale_go_checkout_not_canceled");
  }
  await db.prepare("UPDATE paddle_live_subscriptions SET phase = 'closed' WHERE id = ? AND phase = 'ready'")
    .bind(account.id).run();
}

async function checkRegionalCheckoutQuote(db: D1Database, settings: LiveSettings, id: string) {
  const account = await db.prepare(`SELECT * FROM paddle_live_subscriptions
    WHERE checkout_transaction_id = ? AND phase = 'ready' AND pricing_model IS NOT NULL`).bind(id).first<Account>();
  if (!account) return;
  const checkout = await readLiveCheckout(settings, id, offerFor(account));
  await closeMismatchedRegionalCheckout(db, settings, account, checkout);
}

const periodChange = new Set(["subscription.updated", "subscription.activated", "subscription.canceled",
  "subscription.past_due", "subscription.paused", "subscription.resumed"]);
paddleLiveRoutes.post("/billing/paddle/live-webhook", bodyLimit({ maxSize: 64 * 1024 }), async context => {
  const settings = liveSettings(context.env, context.req.url);
  if (!settings) return context.json({ error: "not_found" }, 404);
  const signature = context.req.header("Paddle-Signature");
  const raw = await context.req.arrayBuffer();
  if (!signature || !await verifyPaddleSignature(raw, signature, settings.webhookSecret)) {
    return context.json({ error: "invalid_signature" }, 403);
  }
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder().decode(raw)); }
  catch { return context.json({ error: "invalid_request" }, 400); }
  const event = eventReference.safeParse(payload);
  if (!event.success) return context.json({ error: "invalid_request" }, 400);
  const { event_type: type, data } = event.data;
  const { DB } = context.env;
  try {
    if (type === "transaction.completed" && transactionId.safeParse(data.id).success) {
      await settlePayment(DB, settings, data.id, data.subscription_id);
    } else if (["transaction.ready", "transaction.updated", "transaction.canceled"].includes(type) && transactionId.safeParse(data.id).success) {
      await checkRegionalCheckoutQuote(DB, settings, data.id);
    } else if (periodChange.has(type) && subscriptionId.safeParse(data.id).success) {
      await reconcileSubscription(DB, settings, data.id);
    } else if ((type === "adjustment.created" || type === "adjustment.updated") && data.transaction_id) {
      await settlePayment(DB, settings, data.transaction_id, data.subscription_id);
    }
  } catch {
    return context.json({ error: "unverified_live_billing_event" }, 502);
  }
  return context.json({ accepted: true });
});
