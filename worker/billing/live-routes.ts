import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { catalogBillingVersion, checkoutTermsVersion, drivePaidPlanIds, drivePaidPlans, goOneTimeTermsVersion, goPurchaseTermsVersion,
  offerVersionSchema, plusBillingVersion, plusOneTimeTermsVersion, plusRegionalPricing, regionalPricingByModel,
  type RegionalPricingModel } from "../../src/shared/drive-paid-plans";
import { AuthorizationError } from "../auth/authorization";
import { resolveContextPrincipal } from "../auth/context-principal";
import type { AppEnvironment } from "../env";
import { readPermissionMember } from "../permissions/access";
import { limitDriveMutation } from "../security/drive-rate-limit";
import { goCoverage, readOneTimeTerms, reconcileLiveEntitlements } from "./live-entitlements";
import {
  cancelLiveCheckout, createLiveTransaction, eventReference, fullyRefunded, isConfirming, legacyPricingModel, liveInvoice,
  livePortal, livePriceMatches, liveSettings, matchesCheckout, matchesPayment, offerSnapshotSchema, readLiveCheckout, readLivePayment, readLiveSubscription, subscriptionId,
  transactionId, type LiveOffer, type LivePayment, type LiveSettings, type LiveSubscription,
  checkoutRecoveryState,
} from "./paddle-live";
import { checkoutRetryAfter, isDefinitiveCheckoutRejection } from "./paddle-request";
import { verifyPaddleSignature } from "./paddle-signature";

export const paddleLiveRoutes = new Hono<AppEnvironment>();
const checkoutLimitPrefix = "paddle-live-create:";
const checkoutPath = "/choirs/:choirId/billing/live-checkout";
const selection = z.object({ plan: z.enum(drivePaidPlanIds),
  acceptTerms: z.enum([goPurchaseTermsVersion, goOneTimeTermsVersion, plusOneTimeTermsVersion]).optional(),
  offerVersion: offerVersionSchema.optional(),
}).strict();
const currentPayerMembership = `EXISTS (SELECT 1 FROM membership_capabilities m JOIN choirs c ON c.id = m.choir_id
  WHERE m.id = paddle_live_subscriptions.owner_membership_id AND m.user_id = paddle_live_subscriptions.owner_user_id
    AND m.choir_id = paddle_live_subscriptions.drive_id
    AND c.is_preview_entry = 0)`;
const accountPath = "/billing/live-subscriptions";
const accountManageable = `((s.phase = 'ready' AND s.checkout_transaction_id IS NOT NULL) OR
  (s.phase IN ('subscribed', 'closed') AND s.customer_id IS NOT NULL AND
    (s.subscription_id IS NOT NULL OR (s.purchase_mode = 'one_time' AND s.phase = 'closed'))))`;
type Plan = typeof drivePaidPlanIds[number];
type Account = {
  id: string;
  drive_id: string;
  // Existing storage columns retain their names. They identify the payer at checkout, independently of Drive ownership.
  owner_membership_id: string;
  owner_user_id: string;
  plan_key: Plan;
  price_id: string;
  currency_code: string;
  unit_amount: string;
  tax_mode: LiveOffer["taxMode"];
  pricing_model: RegionalPricingModel | null;
  offer_snapshot: string | null;
  settled_currency_code: string | null;
  checkout_transaction_id: string | null;
  subscription_id: string | null;
  customer_id: string | null;
  phase: "creating" | "ready" | "subscribed" | "closed" | "review";
  provider_state: LiveSubscription["status"] | null;
  cancel_at_end: number;
  entitled: number;
  purchase_mode: "subscription" | "one_time";
  product_id: string | null;
  storage_bytes: number;
  member_limit: number;
  confirming: number;
  created_at: number;
};

function offerFor(account: Account): LiveOffer {
  const oneTime = account.purchase_mode === "one_time";
  // Orders created before offer snapshots retain their original launch pricing.
  const model = oneTime && account.plan_key === "plus" ? plusRegionalPricing.model : account.pricing_model;
  const legacy = model ? regionalPricingByModel[model] : undefined;
  const snapshot = account.offer_snapshot === null
    ? legacy && { pricing: { base: legacy.base, china: legacy.china } }
    : offerSnapshotSchema.parse(JSON.parse(account.offer_snapshot));
  return {
    priceId: account.price_id, currency: account.currency_code, amount: account.unit_amount,
    taxMode: account.tax_mode, ...snapshot,
    purchaseMode: oneTime ? "one_time" : undefined,
    productId: account.product_id ?? undefined,
  };
}

function visibleOffer(plan: Plan, { currency, amount, taxMode, pricing, offerVersion, purchaseMode }: LiveOffer,
  supportsCatalog: boolean, plusStart?: number) {
  const pricingModel = legacyPricingModel(plan, pricing);
  if (pricing && !pricingModel && !supportsCatalog) return;
  return { plan, currency, amount, taxMode, pricingModel, ...(supportsCatalog && { pricing, offerVersion }),
    ...(purchaseMode === "one_time" && { oneTime: true as const }),
    ...(plan === "plus" && purchaseMode === "one_time" && plusStart !== undefined && { startsAt: plusStart }) };
}

function acceptsOffer(plan: Plan, offer: LiveOffer, version: string | undefined) {
  if (version !== undefined) return version === offer.offerVersion;
  return !offer.pricing || Boolean(legacyPricingModel(plan, offer.pricing));
}

function driveAccount(db: D1Database, drive: string) {
  return db.prepare("SELECT * FROM paddle_live_subscriptions WHERE drive_id = ? AND phase <> 'closed'").bind(drive).first<Account>();
}

export async function readDriveBilling(db: D1Database, settings: LiveSettings, driveId: string,
  actor: { id: string; userId: string; isOwner: boolean }, billingVersion: string | undefined) {
  const supportsCatalog = billingVersion === catalogBillingVersion;
  const supportsPlus = supportsCatalog || billingVersion === plusBillingVersion;
  const now = Date.now();
  const [account, terms, granted] = await Promise.all([driveAccount(db, driveId), readOneTimeTerms(db, driveId, now),
    db.prepare(`SELECT plan_key FROM paddle_live_subscriptions WHERE drive_id = ? AND purchase_mode = 'one_time' AND entitled = 1`)
      .bind(driveId).first<Plan>("plan_key")]);
  if (account?.entitled || (terms?.plan ?? null) !== granted) await db.batch(reconcileLiveEntitlements(db, { driveId }, now));
  const scheduledPlusAt = terms?.plan !== "plus" ? terms?.next_plus ?? undefined : undefined;
  const plusStart = terms?.plan !== "plus" ? terms?.horizon ?? undefined : undefined;
  const oneTimeAccess = {
    ...(terms?.plan && terms.expiry && { plan: terms.plan, expiresAt: terms.expiry }),
    ...(supportsPlus && scheduledPlusAt && { scheduledPlusAt }),
  };
  if (account) {
    const row = account.entitled ? await driveAccount(db, driveId) ?? account : account;
    const ownsBilling = actor.userId === row.owner_user_id;
    const plan = row.entitled ? row.plan_key : undefined;
    if (row.phase === "subscribed") return {
      plan,
      status: row.cancel_at_end ? "canceling" as const
        : row.provider_state === "past_due" || row.provider_state === "paused" ? row.provider_state
          : row.entitled ? "active" as const : "unpaid" as const,
      canManage: ownsBilling && Boolean(row.customer_id && row.subscription_id),
      offers: [],
    };
    const resume = row.phase === "ready" && ownsBilling && actor.id === row.owner_membership_id &&
      (supportsPlus || row.plan_key !== "plus" || row.purchase_mode !== "one_time")
      ? visibleOffer(row.plan_key, offerFor(row), supportsCatalog, plusStart) : undefined;
    return {
      ...oneTimeAccess,
      status: resume ? (row.confirming ? "confirming" as const : "ready" as const) : "processing" as const,
      canManage: false,
      offers: resume ? [{ ...resume,
        limits: { storageGb: row.storage_bytes / 1024 ** 3, members: row.member_limit },
      }] : [],
      ...(row.phase === "creating" && ownsBilling && actor.id === row.owner_membership_id && { checkoutPending: true as const }),
    };
  }
  const quota = await db.prepare(`SELECT plan, storage_limit_bytes, score_limit, member_limit FROM choirs
    WHERE id = ? AND is_preview_entry = 0 AND purged_at IS NULL`).bind(driveId)
    .first<{ plan: "free" | "configured"; storage_limit_bytes: number; score_limit: number | null; member_limit: number | null }>();
  if (!quota) return undefined;
  const offers = (["go", "plus"] as const).flatMap(plan => {
    const offer = settings.offers[plan];
    if (!offer || (plan === "plus" && (!supportsPlus || scheduledPlusAt)) ||
        (plan === "go" && (terms?.plan === "plus" || scheduledPlusAt))) return [];
    const extending = terms?.plan === plan;
    const memberCanBuy = (plan === "go" && (extending || quota.plan === "free")) ||
      (plan === "plus" && quota.plan === "free" && !terms?.horizon);
    if (!actor.isOwner && !memberCanBuy) return [];
    const limits = drivePaidPlans[plan];
    const visible = visibleOffer(plan, offer, supportsCatalog, plusStart);
    return visible && (extending || quota.storage_limit_bytes < limits.storageGb * 1024 ** 3 || quota.score_limit !== null ||
      (quota.member_limit !== null && quota.member_limit < limits.members)) ? [visible] : [];
  });
  if (terms?.expiry || (supportsPlus && scheduledPlusAt) || offers.length) return {
    ...oneTimeAccess, status: terms?.expiry ? "active" as const : scheduledPlusAt ? "processing" as const : "available" as const,
    canManage: false, offers,
  };
}

async function billingUser(context: Context<AppEnvironment>) {
  context.header("Cache-Control", "no-store");
  const settings = liveSettings(context.env, context.req.url, context.req.param("choirId") ? context.req.header("Origin") : undefined);
  if (!settings) return null;
  const userId = context.req.header("x-same-page-owner-user-id");
  if (!userId) return null;
  const principal = await resolveContextPrincipal(context);
  if (principal?.kind !== "user" || principal.userId !== userId) throw new AuthorizationError();
  return { settings, principal };
}

paddleLiveRoutes.post("/choirs/:choirId/billing/expiry-reminder", async context => {
  const access = await billingUser(context);
  if (!access) return context.body(null, 204);
  const driveId = context.req.param("choirId");
  const { DB } = context.env;
  const member = await readPermissionMember(DB, access.principal, driveId);
  if (!member.isOwner) return context.body(null, 204);
  const day = 86_400_000;
  const reminder = await DB.prepare(`${goCoverage}, expiry AS (SELECT MAX(ends_at) AS ends_at FROM coverage)
    INSERT INTO paddle_go_expiry_reminders(drive_id, membership_id, expires_at, days_before)
    SELECT ?1, ?3, ends_at, CASE WHEN ends_at - ?2 <= ?4 THEN 7 ELSE 60 END FROM expiry
    WHERE ends_at - ?2 <= ?5 AND NOT EXISTS (SELECT 1 FROM paddle_live_paid_terms
      WHERE drive_id = ?1 AND plan_key = 'plus' AND ends_at > ?2)
    AND EXISTS (SELECT 1 FROM membership_capabilities
      WHERE id = ?3 AND choir_id = ?1 AND user_id = ?6 AND is_owner = 1)
    ON CONFLICT DO NOTHING RETURNING expires_at AS expiresAt`)
    .bind(driveId, Date.now(), member.id, 7 * day, 60 * day, member.userId).first<{ expiresAt: number }>();
  return reminder ? context.json(reminder) : context.body(null, 204);
});

async function checkoutCooldown(context: Context<AppEnvironment>, key: string) {
  const until = await context.env.DB.prepare("SELECT window_expires_at FROM rate_limits WHERE key = ?")
    .bind(key).first<number>("window_expires_at");
  const now = Date.now();
  return until && until > now ? rateLimitedCheckout(context, Math.ceil((until - now) / 1000)) : null;
}

function rateLimitedCheckout(context: Context<AppEnvironment>, retryAfterSeconds: number) {
  context.header("Retry-After", String(retryAfterSeconds));
  return context.json({ error: "checkout_rate_limited", retryAfterSeconds }, 429);
}

paddleLiveRoutes.post(checkoutPath, bodyLimit({ maxSize: 512 }), async context => {
  const drive = context.req.param("choirId");
  const access = await billingUser(context);
  if (!access) return context.json({ error: "not_found" }, 404);
  const { settings, principal } = access;
  const payer = await readPermissionMember(context.env.DB, principal, drive);
  const parsed = selection.safeParse(await context.req.json().catch(() => null));
  if (!parsed.success) return context.json({ error: "invalid_request" }, 400);
  const { plan, acceptTerms, offerVersion } = parsed.data;
  if (plan === "go" && !acceptTerms) return context.json({ error: "purchase_terms_required" }, 400);
  const limited = await limitDriveMutation(context, payer.userId, "paddle-live-checkout", 6);
  if (limited) return limited;
  const { DB } = context.env;
  const account = await driveAccount(DB, drive);
  if (account) {
    if (account.owner_user_id !== payer.userId || account.owner_membership_id !== payer.id || account.phase !== "ready" ||
      account.plan_key !== plan || !account.checkout_transaction_id) return context.json({ error: "checkout_in_progress" }, 409);
    const offer = offerFor(account);
    const terms = checkoutTermsVersion(plan, offer.purchaseMode === "one_time");
    if (terms && acceptTerms !== terms) return context.json({ error: "purchase_terms_required" }, 400);
    if (!acceptsOffer(plan, offer, offerVersion)) return context.json({ error: "offer_changed" }, 409);
    const existing = await readLiveCheckout(settings, account.checkout_transaction_id, offer).catch(() => null);
    if (offer.purchaseMode === "one_time" && existing?.id === account.checkout_transaction_id && isConfirming(existing, offer, account.id)) {
      await DB.prepare("UPDATE paddle_live_subscriptions SET confirming = 1 WHERE id = ? AND phase = 'ready'").bind(account.id).run();
      if (existing.status !== "ready") return context.json({ confirming: true });
    }
    const scopedCheckout = existing && matchesCheckout(existing, offer, account.id, account.checkout_transaction_id);
    if (existing && offer.pricing && !scopedCheckout) {
      await closeMismatchedRegionalCheckout(DB, settings, account, existing).catch(() => undefined);
    }
    const catalogMatches = !offer.pricing || scopedCheckout && await livePriceMatches(settings, offer).catch(() => false);
    const available = scopedCheckout && catalogMatches &&
      await DB.prepare(`SELECT 1 FROM paddle_live_subscriptions WHERE id = ? AND phase = 'ready' AND ${currentPayerMembership}`).bind(account.id).first();
    return available
      ? context.json({ transactionId: account.checkout_transaction_id, clientToken: settings.clientToken })
      : context.json({ error: "checkout_in_progress" }, 409);
  }
  if (plan === "pro") {
    if (!payer.isOwner) throw new AuthorizationError();
    return context.json({ error: "not_found" }, 404);
  }
  const offer = settings.offers[plan];
  if (!offer) return context.json({ error: "not_found" }, 404);
  const cooldownKey = checkoutLimitPrefix + drive;
  const cooldown = await checkoutCooldown(context, cooldownKey);
  if (cooldown) return cooldown;
  const terms = checkoutTermsVersion(plan, offer.purchaseMode === "one_time");
  if (terms && acceptTerms !== terms) return context.json({ error: "purchase_terms_required" }, 400);
  if (!acceptsOffer(plan, offer, offerVersion)) return context.json({ error: "offer_changed" }, 409);
  if (!await livePriceMatches(settings, offer).catch(() => false)) return context.json({ error: "live_catalog_unavailable" }, 502);

  const intent = crypto.randomUUID();
  const storage = drivePaidPlans[plan].storageGb * 1024 ** 3;
  const members = drivePaidPlans[plan].members;
  const inserted = await DB.prepare(`WITH requested AS (SELECT ? AS plan_key, ? AS purchase_mode, ? AS now), paid AS (
    SELECT p.plan_key, p.starts_at <= r.now AS active FROM paddle_live_paid_terms p CROSS JOIN requested r
    WHERE p.drive_id = ? AND p.ends_at > r.now
  ) INSERT INTO paddle_live_subscriptions
    (id, drive_id, owner_membership_id, owner_user_id, plan_key, price_id, currency_code, unit_amount, tax_mode,
     offer_snapshot, storage_bytes, member_limit, phase, created_at, purchase_terms_version, purchase_mode, product_id)
    SELECT ?, c.id, m.id, m.user_id, r.plan_key, ?, ?, ?, ?, ?, ?, ?, 'creating', r.now, ?, r.purchase_mode, ? FROM choirs c
      JOIN membership_capabilities m ON m.choir_id = c.id
      CROSS JOIN requested r
    WHERE c.id = ? AND m.id = ? AND m.user_id = ? AND c.is_preview_entry = 0
      AND NOT EXISTS (SELECT 1 FROM rate_limits WHERE key = '${checkoutLimitPrefix}' || c.id AND window_expires_at > r.now)
      AND (m.is_owner = 1
        OR (r.plan_key = 'go' AND (c.plan = 'free' OR EXISTS (SELECT 1 FROM paid WHERE plan_key = 'go' AND active)))
        OR (r.plan_key = 'plus' AND r.purchase_mode = 'one_time' AND c.plan = 'free' AND NOT EXISTS (SELECT 1 FROM paid)))
      AND c.purged_at IS NULL AND (c.storage_limit_bytes < ? OR c.score_limit IS NOT NULL OR c.member_limit < ?
        OR (r.purchase_mode = 'one_time' AND EXISTS (SELECT 1 FROM paid WHERE plan_key = r.plan_key AND active)))
      AND NOT EXISTS (SELECT 1 FROM paid p WHERE r.purchase_mode <> 'one_time'
        OR (r.plan_key = 'go' AND p.plan_key = 'plus')
        OR (r.plan_key = 'plus' AND p.plan_key = 'plus' AND NOT EXISTS (SELECT 1 FROM paid WHERE plan_key = 'plus' AND active)))
    ON CONFLICT DO NOTHING`)
    .bind(plan, offer.purchaseMode, Date.now(), drive, intent, offer.priceId, offer.currency, offer.amount,
      offer.taxMode, JSON.stringify({ pricing: offer.pricing, offerVersion: offer.offerVersion }), storage, members, terms ?? null, offer.productId,
      drive, payer.id, payer.userId, storage, members).run();
  if (!inserted.meta.changes) {
    // Another request may have received a rejection while we were checking prices.
    return await checkoutCooldown(context, cooldownKey) ?? context.json({ error: "checkout_in_progress" }, 409);
  }

  let order;
  try { order = await createLiveTransaction(settings, offer, intent); }
  catch (error) {
    // Only a definitive rejection permits a new checkout. Reconcile an unknown POST result before trying again.
    const delay = checkoutRetryAfter(error);
    const close = DB.prepare(`UPDATE paddle_live_subscriptions SET phase = 'closed'
      WHERE id = ? AND phase = 'creating' AND checkout_transaction_id IS NULL`).bind(intent);
    if (delay) {
      // Publish the drive-wide cooldown atomically with releasing this specific reservation.
      const [, closed] = await DB.batch([DB.prepare(`INSERT INTO rate_limits (key, count, window_expires_at)
        SELECT ?, 1, ? FROM paddle_live_subscriptions WHERE id = ? AND phase = 'creating' AND checkout_transaction_id IS NULL
        ON CONFLICT(key) DO UPDATE SET window_expires_at = MAX(window_expires_at, excluded.window_expires_at)`)
        .bind(cooldownKey, Date.now() + delay * 1000, intent), close]);
      if (closed.meta.changes) return rateLimitedCheckout(context, delay);
    } else if (isDefinitiveCheckoutRejection(error)) {
      await close.run();
    }
    return context.json({ error: "checkout_unconfirmed" }, 502);
  }
  const ready = matchesCheckout(order.data, offer, intent, order.id) && order.data.discount_id === null;
  // Record a verified checkout even if membership changed while Paddle was responding. Only a current member can open it here.
  const recorded = await DB.prepare(`UPDATE paddle_live_subscriptions SET checkout_transaction_id = ?,
    phase = CASE WHEN ? = 1 THEN 'ready' ELSE 'review' END
    WHERE id = ? AND phase = 'creating' RETURNING phase, ${currentPayerMembership} AS can_open`)
    .bind(order.id, Number(ready), intent).first<{ phase: Account["phase"]; can_open: number }>() ??
    // transaction.created can reach us before the response to POST /transactions.
    (ready ? await DB.prepare(`SELECT phase, ${currentPayerMembership} AS can_open FROM paddle_live_subscriptions
      WHERE id = ? AND checkout_transaction_id = ? AND phase = 'ready' AND confirming = 0`)
      .bind(intent, order.id).first<{ phase: Account["phase"]; can_open: number }>() : null);
  if (recorded?.phase !== "ready") return context.json({ error: "checkout_unconfirmed" }, 502);
  if (!recorded.can_open) throw new AuthorizationError();
  return context.json({ transactionId: order.id, clientToken: settings.clientToken }, 201);
});

paddleLiveRoutes.post(`${checkoutPath}/cancel`, async context => {
  const drive = context.req.param("choirId");
  const access = await billingUser(context);
  if (!access) return context.json({ error: "not_found" }, 404);
  await readPermissionMember(context.env.DB, access.principal, drive);
  const account = await driveAccount(context.env.DB, drive);
  if (!account || account.owner_user_id !== access.principal.userId) return context.json({ error: "not_found" }, 404);
  return cancelPendingCheckout(context, access.settings, access.principal.userId, account);
});

async function cancelPendingCheckout(context: Context<AppEnvironment>, settings: LiveSettings, payerId: string, account: Account) {
  if (account.phase !== "ready" || !account.checkout_transaction_id) {
    return context.json({ error: "checkout_not_pending" }, 409);
  }
  const limited = await limitDriveMutation(context, payerId, "paddle-live-cancel", 6);
  if (limited) return limited;
  if (account.purchase_mode === "one_time") {
    const offer = offerFor(account);
    const checkout = await readLiveCheckout(settings, account.checkout_transaction_id, offer).catch(() => null);
    if (!checkout || checkout.id !== account.checkout_transaction_id || isConfirming(checkout, offer, account.id)) {
      return context.json({ error: "checkout_not_canceled" }, 409);
    }
  }
  if (!await cancelLiveCheckout(settings, account.checkout_transaction_id).catch(() => false)) {
    return context.json({ error: "checkout_not_canceled" }, 409);
  }
  await context.env.DB.prepare("UPDATE paddle_live_subscriptions SET phase = 'closed' WHERE id = ? AND phase = 'ready'")
    .bind(account.id).run();
  return context.body(null, 204);
}

paddleLiveRoutes.post("/choirs/:choirId/billing/live-portal", async context => {
  const drive = context.req.param("choirId");
  const access = await billingUser(context);
  if (!access) return context.json({ error: "not_found" }, 404);
  await readPermissionMember(context.env.DB, access.principal, drive);
  const account = await driveAccount(context.env.DB, drive);
  if (account?.owner_user_id !== access.principal.userId) return context.json({ error: "not_found" }, 404);
  return manageSubscription(context, access.settings, access.principal.userId, account);
});

async function manageSubscription(context: Context<AppEnvironment>, settings: LiveSettings, payerId: string, account: Account) {
  if (!account.customer_id || !["subscribed", "closed"].includes(account.phase)) {
    return context.json({ error: "not_found" }, 404);
  }
  const limited = await limitDriveMutation(context, payerId, "paddle-live-portal", 6);
  if (limited) return limited;
  const url = account.subscription_id && await livePortal(settings, account.customer_id, account.subscription_id).catch(() => undefined);
  return url ? context.json({ url }) : context.json({ error: "portal_unavailable" }, 502);
}

paddleLiveRoutes.get(accountPath, async context => {
  const access = await billingUser(context);
  if (!access) return context.json({ subscriptions: [] });
  const rows = await context.env.DB.prepare(`SELECT s.id, s.plan_key AS plan, s.created_at AS createdAt,
    CASE WHEN s.phase = 'ready' THEN CASE WHEN s.confirming THEN 'pending' ELSE 'cancel' END
      WHEN s.purchase_mode = 'one_time' THEN CASE WHEN p.total = '0' THEN 'receipt' ELSE 'invoice' END
      ELSE 'portal' END AS action, c.name AS driveName
    FROM paddle_live_subscriptions s
    LEFT JOIN paddle_live_payments p ON p.transaction_id = s.checkout_transaction_id AND s.purchase_mode = 'one_time'
    LEFT JOIN membership_capabilities m ON m.choir_id = s.drive_id AND m.user_id = s.owner_user_id
    LEFT JOIN choirs c ON c.id = m.choir_id
    WHERE s.owner_user_id = ? AND ${accountManageable} ORDER BY s.created_at DESC, s.id`)
    .bind(access.principal.userId).all();
  return context.json({ subscriptions: rows.results });
});

paddleLiveRoutes.post(`${accountPath}/:id/:action`, async context => {
  const { id, action } = context.req.param();
  const access = await billingUser(context);
  if (!access || !z.uuid().safeParse(id).success || !["portal", "cancel", "invoice"].includes(action)) {
    return context.json({ error: "not_found" }, 404);
  }
  const payerId = access.principal.userId;
  const account = await context.env.DB.prepare(`SELECT s.* FROM paddle_live_subscriptions s
    WHERE s.id = ? AND s.owner_user_id = ? AND ${accountManageable}`).bind(id, payerId).first<Account>();
  if (!account) return context.json({ error: "not_found" }, 404);
  if (action === "invoice") {
    if (account.purchase_mode !== "one_time" || account.phase !== "closed" || !account.checkout_transaction_id) return context.json({ error: "not_found" }, 404);
    const limited = await limitDriveMutation(context, payerId, "paddle-live-portal", 6);
    if (limited) return limited;
    const url = await liveInvoice(access.settings, account.checkout_transaction_id).catch(() => undefined);
    return url ? context.json({ url }) : context.json({ error: "invoice_unavailable" }, 502);
  }
  return action === "portal" ? manageSubscription(context, access.settings, payerId, account)
    : cancelPendingCheckout(context, access.settings, payerId, account);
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
  return db.prepare(`UPDATE paddle_live_subscriptions SET
    subscription_id = ?, customer_id = ?, provider_state = ?, provider_updated_at = ?, cancel_at_end = ?,
    settled_currency_code = COALESCE(settled_currency_code, ?),
    phase = CASE WHEN ? = 'canceled' THEN 'closed' ELSE 'subscribed' END
    WHERE id = ? AND phase IN ('ready', 'subscribed') AND
      (provider_updated_at IS NULL OR provider_updated_at <= ?)`)
    .bind(subscription.id, subscription.customer_id, subscription.status, version,
      Number(subscription.scheduled_change?.action === "cancel"), regionalCurrency, subscription.status, account.id, version);
}

function accountForSubscription(db: D1Database, id: string) {
  return db.prepare("SELECT * FROM paddle_live_subscriptions WHERE subscription_id = ? AND phase = 'subscribed'")
    .bind(id).first<Account>();
}

function paymentVersion(payment: LivePayment) {
  return (payment.adjustments ?? []).reduce((latest, adjustment) => Math.max(latest, Date.parse(adjustment.updated_at)),
    Date.parse(payment.updated_at));
}

function recordPayment(db: D1Database, account: Account, payment: LivePayment, period: NonNullable<LivePayment["billing_period"]>) {
  return db.prepare(`INSERT INTO paddle_live_payments
    (transaction_id, account_id, starts_at, ends_at, discount_id, total, refunded, provider_updated_at)
    SELECT ?, id, ?, ?, ?, ?, ?, ? FROM paddle_live_subscriptions
    WHERE id = ? AND subscription_id = ? AND phase IN ('subscribed', 'closed')
    ON CONFLICT(transaction_id) DO UPDATE SET refunded = excluded.refunded, provider_updated_at = excluded.provider_updated_at
    WHERE account_id = excluded.account_id AND provider_updated_at < excluded.provider_updated_at`)
    .bind(payment.id, Date.parse(period.starts_at), Date.parse(period.ends_at), payment.discount_id,
      payment.details.totals.total, Number(fullyRefunded(payment)), paymentVersion(payment), account.id, payment.subscription_id);
}

function recordOneTimePayment(db: D1Database, account: Account, payment: LivePayment, completedAt: number) {
  return db.prepare(`WITH term AS (
    SELECT id, MAX(?, COALESCE((SELECT MAX(ends_at) FROM paddle_live_paid_terms WHERE drive_id = s.drive_id), 0)) AS starts_at
    FROM paddle_live_subscriptions s WHERE id = ? AND phase = 'ready'
  ) INSERT INTO paddle_live_payments
    (transaction_id, account_id, starts_at, ends_at, discount_id, total, refunded, provider_updated_at)
    SELECT ?, id, starts_at,
      1000 * CAST(strftime('%s', starts_at / 1000, 'unixepoch', '+1 year') AS INTEGER) + starts_at % 1000
        - CASE WHEN strftime('%m-%d', starts_at / 1000, 'unixepoch') = '02-29' THEN 86400000 ELSE 0 END,
      ?, ?, ?, ? FROM term WHERE true ON CONFLICT DO NOTHING`)
    .bind(completedAt, account.id, payment.id, payment.discount_id, payment.details.totals.total,
      Number(fullyRefunded(payment)), paymentVersion(payment));
}

async function settleOneTime(db: D1Database, account: Account, payment: LivePayment, completedAt?: string, adjustment = false) {
  if (payment.subscription_id !== null || payment.billing_period !== null || payment.origin !== "api" ||
      (account.customer_id && account.customer_id !== payment.customer_id)) throw new Error("one_time_payment_mismatch");
  const statements = [];
  if (account.phase === "ready" && !adjustment) {
    const completed = Date.parse(completedAt ?? "");
    if (!Number.isFinite(completed) || completed < account.created_at - 60_000 || completed > Date.now() + 60_000) {
      throw new Error("invalid_one_time_completion");
    }
    statements.push(recordOneTimePayment(db, account, payment, completed), db.prepare(`UPDATE paddle_live_subscriptions
      SET phase = 'closed', customer_id = ?, settled_currency_code = ?, confirming = 0
      WHERE id = ? AND phase = 'ready' AND EXISTS (SELECT 1 FROM paddle_live_payments WHERE transaction_id = ?)`)
      .bind(payment.customer_id, payment.currency_code, account.id, payment.id));
  }
  // An adjustment may arrive before the signed completion. Paddle retries until there is a recorded order to adjust.
  if (adjustment && account.phase === "ready") throw new Error("one_time_completion_pending");
  statements.push(db.prepare(`UPDATE paddle_live_payments SET refunded = ?, provider_updated_at = ?
    WHERE transaction_id = ? AND account_id = ? AND provider_updated_at < ?`)
    .bind(Number(fullyRefunded(payment)), paymentVersion(payment), payment.id, account.id, paymentVersion(payment)));
  await db.batch([...statements, ...reconcileLiveEntitlements(db, { driveId: account.drive_id })]);
}

async function settlePayment(db: D1Database, settings: LiveSettings, id: string, eventSubscription?: string | null, completedAt?: string, adjustment = false) {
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
  if (linked.purchase_mode === "one_time") return settleOneTime(db, linked, payment, completedAt, adjustment);
  if (!payment.subscription_id) throw new Error("missing_live_subscription");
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
    if (account.purchase_mode === "one_time" && isConfirming(checkout, offerFor(account), account.id)) return;
    if (matchesCheckout(checkout, offerFor(account), account.id, checkout.id)) return;
    if (!await cancelLiveCheckout(settings, checkout.id)) throw new Error("stale_regional_checkout_not_canceled");
  }
  await db.prepare("UPDATE paddle_live_subscriptions SET phase = 'closed' WHERE id = ? AND phase = 'ready'")
    .bind(account.id).run();
}

// Signed custom_data only identifies a candidate. Verify the current transaction against the
// original offer before binding it, even if the creation request is still in flight.
async function recoverCheckout(db: D1Database, settings: LiveSettings, id: string, intent: string) {
  const account = await db.prepare(`SELECT * FROM paddle_live_subscriptions
    WHERE id = ? AND phase = 'creating' AND checkout_transaction_id IS NULL`).bind(intent).first<Account>();
  if (!account) return false;
  const offer = offerFor(account);
  const order = await readLiveCheckout(settings, id, offer);
  const state = checkoutRecoveryState(order, offer, intent, id);
  if (!state) throw new Error("live_checkout_mismatch");
  const recorded = await db.prepare(`UPDATE paddle_live_subscriptions SET checkout_transaction_id = ?, phase = ?, confirming = ?
    WHERE id = ? AND phase = 'creating' AND checkout_transaction_id IS NULL`)
    .bind(id, state === "closed" ? "closed" : "ready", Number(state === "confirming"), intent).run();
  return recorded.meta.changes === 1;
}

async function checkRegionalCheckoutQuote(db: D1Database, settings: LiveSettings, id: string) {
  const account = await db.prepare(`SELECT * FROM paddle_live_subscriptions
    WHERE checkout_transaction_id = ? AND phase = 'ready' AND
      (offer_snapshot IS NOT NULL OR pricing_model IS NOT NULL OR (plan_key = 'plus' AND purchase_mode = 'one_time'))`).bind(id).first<Account>();
  if (!account) return;
  const checkout = await readLiveCheckout(settings, id, offerFor(account));
  if (account.purchase_mode === "one_time" && checkout.id === id) {
    await db.prepare("UPDATE paddle_live_subscriptions SET confirming = ? WHERE id = ? AND phase = 'ready'")
      .bind(Number(isConfirming(checkout, offerFor(account), account.id)), account.id).run();
  }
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
  const { event_type: type, occurred_at: completedAt, data } = event.data;
  const { DB } = context.env;
  try {
    if (["transaction.created", "transaction.ready", "transaction.updated", "transaction.canceled", "transaction.completed"].includes(type)
      && transactionId.safeParse(data.id).success) {
      const recovered = data.origin === "api" && data.custom_data &&
        await recoverCheckout(DB, settings, data.id, data.custom_data.samepage_live_checkout);
      if (type === "transaction.completed") {
        // A signed card-update notification contains no subscription payment to credit.
        if (data.origin !== "subscription_payment_method_change") await settlePayment(DB, settings, data.id, data.subscription_id, completedAt);
      } else if (type !== "transaction.created" && !recovered) await checkRegionalCheckoutQuote(DB, settings, data.id);
    } else if (periodChange.has(type) && subscriptionId.safeParse(data.id).success) {
      await reconcileSubscription(DB, settings, data.id);
    } else if ((type === "adjustment.created" || type === "adjustment.updated") && data.transaction_id) {
      await settlePayment(DB, settings, data.transaction_id, data.subscription_id, undefined, true);
    }
  } catch {
    return context.json({ error: "unverified_live_billing_event" }, 502);
  }
  return context.json({ accepted: true });
});
