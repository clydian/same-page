import { z } from "zod";
import { goRegionalPricing, offerVersionSchema, paddleInvoiceSchema, plusRegionalPricing, regionalPriceSchema, type RegionalPrice } from "../../src/shared/drive-paid-plans";
import { connectionOrigins } from "../connection/config";
import type { Env } from "../env";
import { requestLive } from "./paddle-request";

const serviceOrigin = "https://samepage.clyapps.com";
const paddleId = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[a-z0-9]{26}$`));
const priceId = paddleId("pri");
const productId = paddleId("pro");
const discountId = paddleId("dsc");
const addressId = paddleId("add");
export const transactionId = paddleId("txn");
export const subscriptionId = paddleId("sub");
const customerId = paddleId("ctm");
const currency = z.string().regex(/^[A-Z]{3}$/);
const minorAmount = z.string().regex(/^(?:0|[1-9][0-9]{0,11})$/);
const positiveAmount = minorAmount.refine(amount => amount !== "0");
const taxMode = z.enum(["internal", "external"]);

const oneTimeOffer = z.strictObject({
  priceId,
  productId,
  pricing: regionalPriceSchema,
});
const catalogSchema = z.strictObject({
  version: z.string().regex(/^[a-zA-Z0-9._-]{1,32}$/),
  go: oneTimeOffer.optional(),
  plus: oneTimeOffer.optional(),
}).refine(({ go, plus }) => !go || !plus || go.priceId !== plus.priceId);
export const offerSnapshotSchema = z.strictObject({ pricing: regionalPriceSchema, offerVersion: offerVersionSchema });
type PublishedOffer = LiveOffer & z.infer<typeof offerSnapshotSchema> & { productId: string; purchaseMode: "one_time" };

function activeOffer(version: string, offer: z.infer<typeof oneTimeOffer> | undefined): PublishedOffer | undefined {
  if (!offer) return;
  const { priceId, productId, pricing } = offer;
  // Check the actual quoted terms even if an operator reused the catalog's label.
  const offerVersion = [version, priceId, productId, pricing.base.amount, pricing.china.amount].join("/");
  return { ...offer, ...pricing.base, taxMode: "external", purchaseMode: "one_time", offerVersion };
}

export function legacyPricingModel(plan: "go" | "plus" | "pro", pricing: RegionalPrice | undefined) {
  const previous = plan === "go" ? goRegionalPricing : plan === "plus" ? plusRegionalPricing : undefined;
  if (pricing && previous && pricing.base.amount === previous.base.amount && pricing.china.amount === previous.china.amount) {
    return previous.model;
  }
}
export const liveClientToken = z.string().regex(/^live_[A-Za-z0-9_-]+$/);
const credentials = z.object({
  apiKey: z.string().regex(/^pdl_live_apikey_[a-z0-9]{26}_[a-zA-Z0-9]{22}_[a-zA-Z0-9]{3}$/),
  clientToken: liveClientToken,
  webhookSecret: z.string().min(1),
});

export type LiveOffer = {
  priceId: string;
  currency: string;
  amount: string;
  taxMode: z.infer<typeof taxMode>;
  pricing?: RegionalPrice;
  offerVersion?: string;
  purchaseMode?: "one_time";
  productId?: string;
};

export function isLiveBillingOrigin(env: Env, requestUrl: string) {
  return new URL(env.BETTER_AUTH_URL).origin === serviceOrigin && new URL(requestUrl).origin === serviceOrigin;
}

export function liveSettings(env: Env, requestUrl: string, pageOrigin?: string) {
  const entry = new URL(requestUrl).origin;
  if (new URL(env.BETTER_AUTH_URL).origin !== entry) return null;
  if (entry !== serviceOrigin && (pageOrigin !== serviceOrigin || env.CONNECTION_PRIMARY_ORIGIN !== serviceOrigin ||
    !connectionOrigins(env)?.includes(entry))) return null;
  const auth = credentials.safeParse({
    apiKey: env.PADDLE_LIVE_API_KEY, clientToken: env.PADDLE_LIVE_CLIENT_TOKEN, webhookSecret: env.PADDLE_LIVE_WEBHOOK_SECRET,
  });
  if (!auth.success || auth.data.webhookSecret === env.PADDLE_SANDBOX_WEBHOOK_SECRET) return null;
  const catalog = catalogSchema.safeParse(env.PADDLE_LIVE_OFFERS).data;
  // Changes to the offer catalog must not interrupt webhooks for existing subscriptions.
  const offers = catalog ? { go: activeOffer(catalog.version, catalog.go), plus: activeOffer(catalog.version, catalog.plus) } : {};
  return { ...auth.data, offers, catalog };
}

export type LiveSettings = NonNullable<ReturnType<typeof liveSettings>>;

const priceTerms = z.object({
  id: priceId,
  product_id: productId,
  type: z.literal("standard"),
  tax_mode: taxMode,
  billing_cycle: z.object({ interval: z.literal("year"), frequency: z.literal(1) }).nullable(),
  quantity: z.object({ minimum: z.literal(1), maximum: z.literal(1) }),
  unit_price: z.object({ amount: positiveAmount, currency_code: currency }),
  unit_price_overrides: z.array(z.object({
    country_codes: z.array(z.string()),
    unit_price: z.object({ amount: positiveAmount, currency_code: currency }),
  })),
  trial_period: z.null(),
});
function matchesPrice(price: z.infer<typeof priceTerms>, offer: LiveOffer) {
  if (price.id !== offer.priceId || price.unit_price.amount !== offer.amount ||
    price.unit_price.currency_code !== offer.currency || price.tax_mode !== offer.taxMode) return false;
  if (offer.purchaseMode === "one_time" ? price.billing_cycle !== null || price.product_id !== offer.productId : price.billing_cycle === null) return false;
  const [override] = price.unit_price_overrides;
  if (!offer.pricing) return price.unit_price_overrides.length === 0;
  const { china } = offer.pricing;
  return price.unit_price_overrides.length === 1 && override.country_codes.length === 1 &&
    override.country_codes[0] === china.country && override.unit_price.currency_code === china.currency &&
    override.unit_price.amount === china.amount;
}

const currencyConversions = z.object({ data: z.record(currency, z.object({ enabled: z.boolean() })) });
const quoteTotals = z.object({ currency_code: currency, subtotal: minorAmount });
const previewQuote = z.object({ data: z.object({
  address: z.object({ country_code: z.string() }),
  currency_code: currency,
  details: z.object({ totals: quoteTotals }),
}) });

async function regionalPreviewMatches(settings: LiveSettings, priceId: string, pricing: RegionalPrice, country: string, postalCode: string) {
  const response = await requestLive("/transactions/preview", settings.apiKey, {
    items: [{ price_id: priceId, quantity: 1 }],
    address: { country_code: country, postal_code: postalCode },
  });
  const preview = previewQuote.safeParse(response);
  return preview.success && preview.data.data.address.country_code === country &&
    matchesQuoteTotals(preview.data.data, country, pricing);
}

export async function livePriceMatches(settings: LiveSettings, offer: LiveOffer) {
  const [price, conversions] = await Promise.all([
    requestLive(`/prices/${offer.priceId}`, settings.apiKey),
    offer.pricing ? requestLive("/settings/currency-conversions", settings.apiKey) : null,
  ]);
  const result = z.object({ data: priceTerms.extend({ status: z.literal("active") }) }).safeParse(price);
  if (!result.success || !matchesPrice(result.data.data, offer)) return false;
  if (!offer.pricing) return true;
  const pricing = offer.pricing;
  const parsed = currencyConversions.safeParse(conversions);
  if (!parsed.success || !parsed.data.data[pricing.base.currency] || Object.entries(parsed.data.data)
    .some(([code, setting]) => code !== pricing.base.currency && setting.enabled)) return false;
  const quotes = await Promise.all([
    regionalPreviewMatches(settings, offer.priceId, pricing, pricing.china.country, "100000"),
    regionalPreviewMatches(settings, offer.priceId, pricing, "US", "10001"),
  ]);
  return quotes.every(Boolean);
}

const billingPeriod = z.object({ starts_at: z.iso.datetime({ offset: true }), ends_at: z.iso.datetime({ offset: true }) });
const address = z.object({ id: addressId, country_code: z.string().regex(/^[A-Z]{2}$/) });
const checkoutMetadata = z.object({ samepage_live_checkout: z.uuid() });
const transaction = z.object({
  id: transactionId,
  origin: z.string(),
  collection_mode: z.literal("automatic"),
  status: z.string(),
  subscription_id: subscriptionId.nullable(),
  customer_id: customerId.nullable(),
  address_id: addressId.nullish(),
  address: address.nullish(),
  details: z.object({ totals: quoteTotals.nullish() }).nullish(),
  currency_code: currency,
  discount_id: discountId.nullable(),
  items: z.tuple([z.object({ price: priceTerms, quantity: z.literal(1) })]),
  custom_data: checkoutMetadata.nullable(),
  billing_period: billingPeriod.nullable(),
  payments: z.array(z.object({ status: z.string(), amount: minorAmount })).optional(),
});
const transactionResult = z.object({ data: transaction });
const transactionReference = z.object({ data: z.object({ id: transactionId }) });
const completedTransaction = transaction.extend({
  status: z.literal("completed"),
  updated_at: z.iso.datetime({ offset: true }),
  customer_id: customerId,
  details: z.object({ totals: quoteTotals.extend({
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
  occurred_at: z.iso.datetime({ offset: true }).optional(),
  data: z.object({
    id: z.string(),
    origin: z.string().optional(),
    custom_data: checkoutMetadata.nullish().catch(null),
    subscription_id: subscriptionId.nullish(),
    transaction_id: transactionId.optional(),
  }),
});

type CheckoutOrder = z.infer<typeof transaction>;

function matchesIntent(order: CheckoutOrder, intent: string) {
  return order.origin === "api" && order.custom_data?.samepage_live_checkout === intent && order.subscription_id === null;
}

export function checkoutRecoveryState(order: CheckoutOrder, offer: LiveOffer, intent: string, id: string) {
  if (order.id !== id) return;
  if (order.status === "canceled" && matchesIntent(order, intent) && matchesPrice(order.items[0].price, offer)) return "closed";
  if (offer.purchaseMode === "one_time" && isConfirming(order, offer, intent)) return "confirming";
  if (matchesCheckout(order, offer, intent, id) && order.discount_id === null) return "ready";
}

export function isConfirming(order: CheckoutOrder, offer: LiveOffer, intent: string) {
  if (!matchesIntent(order, intent) || !matchesPrice(order.items[0].price, offer)) return false;
  return order.status === "paid" || order.status === "completed" || (order.status === "ready" &&
    Boolean(order.payments?.some(payment => ["authorized", "authorized_flagged", "captured"].includes(payment.status))));
}

function matchesQuoteTotals(order: Pick<CheckoutOrder, "currency_code" | "details">, country: string, pricing: RegionalPrice) {
  const totals = order.details?.totals;
  const expected = country === pricing.china.country ? pricing.china : pricing.base;
  return order.currency_code === expected.currency && totals?.currency_code === expected.currency &&
    totals.subtotal === expected.amount;
}

function matchesRegionalQuote(order: CheckoutOrder, pricing: RegionalPrice) {
  return !!order.address && order.address.id === order.address_id && matchesQuoteTotals(order, order.address.country_code, pricing);
}

export function matchesCheckout(order: CheckoutOrder, offer: LiveOffer, intent: string, id: string) {
  if (id !== order.id || !["draft", "ready"].includes(order.status) || !matchesIntent(order, intent) ||
    !matchesPrice(order.items[0].price, offer)) return false;
  if (!offer.pricing) return order.currency_code === offer.currency;
  // Let Paddle quote an unlocated draft when the buyer supplies a billing address.
  if (order.status === "draft" && !order.address_id && !order.address) return true;
  return matchesRegionalQuote(order, offer.pricing);
}

export async function createLiveTransaction(settings: LiveSettings, offer: LiveOffer, intent: string) {
  const response = await requestLive("/transactions", settings.apiKey, {
    collection_mode: "automatic",
    ...(!offer.pricing && { currency_code: offer.currency }),
    items: [{ price_id: offer.priceId, quantity: 1 }],
    custom_data: { samepage_live_checkout: intent },
  });
  const id = transactionReference.parse(response).data.id;
  return { id, data: transactionResult.parse(response).data };
}

export async function readLiveCheckout(settings: LiveSettings, id: string, offer: LiveOffer) {
  const include = offer.pricing ? "?include=address" : "";
  return transactionResult.parse(await requestLive(`/transactions/${id}${include}`, settings.apiKey)).data;
}

export async function cancelLiveCheckout(settings: LiveSettings, id: string) {
  const result = z.object({ data: z.object({ id: transactionId, status: z.literal("canceled") }) }).parse(
    await requestLive(`/transactions/${id}`, settings.apiKey, { status: "canceled" }, "PATCH"),
  );
  return result.data.id === id;
}

export async function readLivePayment(settings: LiveSettings, id: string, offer: LiveOffer) {
  const include = offer.pricing ? "discount,adjustments,address" : "discount,adjustments";
  return z.object({ data: completedTransaction }).parse(
    await requestLive(`/transactions/${id}?include=${include}`, settings.apiKey),
  ).data;
}

export type LivePayment = Awaited<ReturnType<typeof readLivePayment>>;

export function matchesPayment(order: LivePayment, offer: LiveOffer) {
  const { totals } = order.details;
  const quoteMatches = offer.pricing ? matchesRegionalQuote(order, offer.pricing)
    : order.currency_code === offer.currency && totals.currency_code === offer.currency;
  if (!quoteMatches || !matchesPrice(order.items[0].price, offer) || totals.total !== totals.grand_total) return false;
  const discountAmount = BigInt(totals.discount);
  const total = BigInt(totals.total);
  const captured = order.payments.filter(payment => payment.status === "captured")
    .reduce((sum, payment) => sum + BigInt(payment.amount), 0n);
  if (BigInt(totals.subtotal) - discountAmount + BigInt(totals.tax) !== total || captured !== total) return false;
  if (order.discount_id === null) {
    return discountAmount === 0n && total > 0n && (Boolean(offer.pricing) ||
      (offer.taxMode === "internal" ? total === BigInt(offer.amount) : totals.subtotal === offer.amount));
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
  management_urls: z.object({ cancel: z.url().nullish(), view_subscription: z.url().nullish() }).optional(),
  items: z.array(z.object({ price: z.object({ id: priceId }), quantity: z.number() })),
});

export async function readLiveSubscription(settings: LiveSettings, id: string) {
  const { data } = z.object({ data: subscription }).parse(await requestLive(`/subscriptions/${id}`, settings.apiKey));
  if (data.id !== id) throw new Error("paddle_subscription_id_mismatch");
  return data;
}
export type LiveSubscription = Awaited<ReturnType<typeof readLiveSubscription>>;

export async function liveInvoice(settings: LiveSettings, transaction: string) {
  return z.object({ data: paddleInvoiceSchema }).parse(await requestLive(`/transactions/${transaction}/invoice`, settings.apiKey)).data.url;
}

export async function livePortal(settings: LiveSettings, customer: string, id: string) {
  const subscription = await readLiveSubscription(settings, id);
  const link = subscription.management_urls?.view_subscription ?? subscription.management_urls?.cancel;
  if (subscription.customer_id !== customer || !link) return undefined;
  const url = new URL(link);
  if (url.username || url.password ||
    (url.origin !== "https://customer-portal.paddle.com" && url.origin !== "https://buyer-portal.paddle.com")) return undefined;
  // Paddle must verify the shopper's email. Owning this Drive is not proof of Paddle account ownership.
  url.searchParams.delete("token");
  url.hash = "";
  return url.href;
}
