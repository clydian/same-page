import { z } from "zod";
import { drivePaidPlanIds } from "../../src/shared/drive-paid-plans";
import type { Env } from "../env";

const serviceOrigin = "https://samepage.clyapps.com";
const apiOrigin = "https://api.paddle.com";
const paddleId = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[a-z0-9]{26}$`));
const priceId = paddleId("pri");
const discountId = paddleId("dsc");
export const transactionId = paddleId("txn");
export const subscriptionId = paddleId("sub");
const customerId = paddleId("ctm");
const currency = z.string().regex(/^[A-Z]{3}$/);
const minorAmount = z.string().regex(/^(?:0|[1-9][0-9]{0,11})$/);
const positiveAmount = minorAmount.refine(amount => amount !== "0");
const taxMode = z.enum(["internal", "external"]);

export const liveOffer = z.object({
  priceId,
  currency,
  amount: positiveAmount,
  taxMode,
});
const catalogSchema = z.partialRecord(z.enum(drivePaidPlanIds), liveOffer).refine(catalog =>
  new Set(Object.values(catalog).map(offer => offer.priceId)).size === Object.keys(catalog).length);
const credentials = z.object({
  apiKey: z.string().regex(/^pdl_live_apikey_[a-z0-9]{26}_[a-zA-Z0-9]{22}_[a-zA-Z0-9]{3}$/),
  clientToken: z.string().startsWith("live_").min(6),
  webhookSecret: z.string().min(1),
});

export type LiveOffer = z.infer<typeof liveOffer>;

export function liveSettings(env: Env, requestUrl: string) {
  if (new URL(env.BETTER_AUTH_URL).origin !== serviceOrigin || new URL(requestUrl).origin !== serviceOrigin) return null;
  const auth = credentials.safeParse({
    apiKey: env.PADDLE_LIVE_API_KEY, clientToken: env.PADDLE_LIVE_CLIENT_TOKEN, webhookSecret: env.PADDLE_LIVE_WEBHOOK_SECRET,
  });
  if (!auth.success || auth.data.webhookSecret === env.PADDLE_SANDBOX_WEBHOOK_SECRET) return null;
  let catalog: unknown;
  try { catalog = JSON.parse(env.PADDLE_LIVE_CATALOG ?? "{}"); } catch { catalog = {}; }
  const parsed = catalogSchema.safeParse(catalog);
  // Changes to the offer catalog must not interrupt webhooks for existing subscriptions.
  return { ...auth.data, offers: parsed.success ? parsed.data : {} };
}

export type LiveSettings = NonNullable<ReturnType<typeof liveSettings>>;

const priceTerms = z.object({
  id: priceId,
  product_id: paddleId("pro"),
  type: z.literal("standard"),
  tax_mode: taxMode,
  billing_cycle: z.object({ interval: z.literal("year"), frequency: z.literal(1) }),
  quantity: z.object({ minimum: z.literal(1), maximum: z.literal(1) }),
  unit_price: z.object({ amount: positiveAmount, currency_code: currency }),
  unit_price_overrides: z.array(z.unknown()).length(0),
  trial_period: z.null(),
});
function matchesPrice(price: z.infer<typeof priceTerms>, offer: LiveOffer) {
  return price.id === offer.priceId && price.unit_price.amount === offer.amount &&
    price.unit_price.currency_code === offer.currency && price.tax_mode === offer.taxMode;
}

export class PaddleRequestError extends Error {
  constructor(readonly status: number) { super("paddle_live_request_failed"); }
}

async function requestLive(path: string, apiKey: string, body?: unknown, method = body ? "POST" : "GET"): Promise<unknown> {
  const response = await fetch(`${apiOrigin}${path}`, {
    method,
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Paddle-Version": "1" },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
    signal: AbortSignal.timeout(3_000),
  });
  if (!response.ok) throw new PaddleRequestError(response.status);
  return response.json();
}

export async function livePriceMatches(settings: LiveSettings, offer: LiveOffer) {
  const result = z.object({ data: priceTerms.extend({ status: z.literal("active") }) })
    .safeParse(await requestLive(`/prices/${offer.priceId}`, settings.apiKey));
  return result.success && matchesPrice(result.data.data, offer);
}

const billingPeriod = z.object({ starts_at: z.iso.datetime({ offset: true }), ends_at: z.iso.datetime({ offset: true }) });
const transaction = z.object({
  id: transactionId,
  origin: z.string(),
  collection_mode: z.literal("automatic"),
  status: z.string(),
  subscription_id: subscriptionId.nullable(),
  customer_id: customerId.nullable(),
  currency_code: currency,
  discount_id: discountId.nullable(),
  items: z.tuple([z.object({ price: priceTerms, quantity: z.literal(1) })]),
  custom_data: z.object({ samepage_live_checkout: z.uuid() }).nullable(),
  billing_period: billingPeriod.nullable(),
});
const transactionResult = z.object({ data: transaction });
const transactionReference = z.object({ data: z.object({ id: transactionId }) });
const completedTransaction = transaction.extend({
  status: z.literal("completed"),
  updated_at: z.iso.datetime({ offset: true }),
  subscription_id: subscriptionId,
  customer_id: customerId,
  details: z.object({ totals: z.object({
    currency_code: currency,
    subtotal: positiveAmount,
    tax: minorAmount,
    discount: minorAmount,
    total: minorAmount,
    grand_total: minorAmount,
    balance: z.literal("0"),
    credit: z.literal("0"),
  }) }),
  payments: z.array(z.object({ status: z.string(), amount: minorAmount })),
  discount: z.object({
    id: discountId,
    mode: z.literal("standard"),
    type: z.enum(["percentage", "flat", "flat_per_seat"]),
    restrict_to: z.array(z.string()).nullable(),
  }).nullish(),
  adjustments: z.array(z.object({
    action: z.string(), status: z.string(), currency_code: currency, updated_at: z.iso.datetime({ offset: true }),
    totals: z.object({ total: z.string().regex(/^-?\d{1,12}$/) }),
  })).optional(),
});
export const eventReference = z.object({
  event_type: z.string(),
  data: z.object({
    id: z.string(),
    subscription_id: subscriptionId.nullish(),
    transaction_id: transactionId.optional(),
  }),
});

export function matchesCheckout(order: z.infer<typeof transaction>, offer: LiveOffer, intent: string, id: string) {
  return id === order.id && order.origin === "api" && ["draft", "ready"].includes(order.status) &&
    order.subscription_id === null && order.currency_code === offer.currency &&
    order.custom_data?.samepage_live_checkout === intent && matchesPrice(order.items[0].price, offer);
}

export async function createLiveTransaction(settings: LiveSettings, offer: LiveOffer, intent: string) {
  const response = await requestLive("/transactions", settings.apiKey, {
    collection_mode: "automatic", currency_code: offer.currency,
    items: [{ price_id: offer.priceId, quantity: 1 }],
    custom_data: { samepage_live_checkout: intent },
  });
  const id = transactionReference.parse(response).data.id;
  return { id, data: transactionResult.parse(response).data };
}

export async function readLiveCheckout(settings: LiveSettings, id: string) {
  return transactionResult.parse(await requestLive(`/transactions/${id}`, settings.apiKey)).data;
}

export async function cancelLiveCheckout(settings: LiveSettings, id: string) {
  const result = z.object({ data: z.object({ id: transactionId, status: z.literal("canceled") }) }).parse(
    await requestLive(`/transactions/${id}`, settings.apiKey, { status: "canceled" }, "PATCH"),
  );
  return result.data.id === id;
}

export async function readLivePayment(settings: LiveSettings, id: string) {
  return z.object({ data: completedTransaction }).parse(
    await requestLive(`/transactions/${id}?include=discount,adjustments`, settings.apiKey),
  ).data;
}

export type LivePayment = Awaited<ReturnType<typeof readLivePayment>>;

export function matchesPayment(order: LivePayment, offer: LiveOffer) {
  const { totals } = order.details;
  if (order.currency_code !== offer.currency || totals.currency_code !== offer.currency ||
    !matchesPrice(order.items[0].price, offer) || totals.total !== totals.grand_total) return false;
  const discountAmount = BigInt(totals.discount);
  const total = BigInt(totals.total);
  const captured = order.payments.filter(payment => payment.status === "captured")
    .reduce((sum, payment) => sum + BigInt(payment.amount), 0n);
  if (BigInt(totals.subtotal) - discountAmount + BigInt(totals.tax) !== total || captured !== total) return false;
  if (order.discount_id === null) {
    return discountAmount === 0n && total > 0n && (offer.taxMode === "internal"
      ? total === BigInt(offer.amount) : totals.subtotal === offer.amount);
  }
  // A zero balance alone can also be credits or an unrelated purchase. Only apply catalog discounts from Paddle.
  const discount = order.discount;
  const price = order.items[0].price;
  return discount?.id === order.discount_id && discountAmount > 0n &&
    (discount.restrict_to === null || discount.restrict_to.includes(offer.priceId) ||
      discount.restrict_to.includes(price.product_id));
}

export function fullyRefunded(order: LivePayment) {
  const total = BigInt(order.details.totals.total);
  if (total === 0n) return false;
  let returned = 0n;
  for (const adjustment of order.adjustments ?? []) {
    if (adjustment.status !== "approved" || adjustment.currency_code !== order.currency_code) continue;
    const amount = BigInt(adjustment.totals.total.replace(/^-/, ""));
    if (adjustment.action === "refund" || adjustment.action === "chargeback") returned += amount;
    if (adjustment.action === "chargeback_reverse") returned -= amount;
  }
  return returned >= total;
}

const subscription = z.object({
  id: subscriptionId,
  customer_id: customerId,
  currency_code: currency,
  collection_mode: z.literal("automatic"),
  status: z.enum(["active", "past_due", "paused", "canceled", "trialing"]),
  updated_at: z.iso.datetime({ offset: true }),
  current_billing_period: billingPeriod.nullable(),
  first_billed_at: z.iso.datetime({ offset: true }).nullish(),
  scheduled_change: z.object({ action: z.string() }).nullable(),
  management_urls: z.object({ cancel: z.url().nullable() }).optional(),
  items: z.array(z.object({ price: z.object({ id: priceId }), quantity: z.number() })),
});

export async function readLiveSubscription(settings: LiveSettings, id: string) {
  const { data } = z.object({ data: subscription }).parse(await requestLive(`/subscriptions/${id}`, settings.apiKey));
  if (data.id !== id) throw new Error("paddle_subscription_id_mismatch");
  return data;
}
export type LiveSubscription = Awaited<ReturnType<typeof readLiveSubscription>>;

export async function livePortal(settings: LiveSettings, customer: string, id: string) {
  const subscription = await readLiveSubscription(settings, id);
  if (subscription.customer_id !== customer || !subscription.management_urls?.cancel) return undefined;
  const url = new URL(subscription.management_urls.cancel);
  if (url.username || url.password ||
    (url.origin !== "https://customer-portal.paddle.com" && url.origin !== "https://buyer-portal.paddle.com")) return undefined;
  // Paddle must verify the shopper's email. Owning this Drive is not proof of Paddle account ownership.
  url.searchParams.delete("token");
  url.hash = "";
  return url.href;
}
