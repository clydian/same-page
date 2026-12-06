import { z } from "zod";
import type { Env } from "../env";

const liveOrigin = "https://samepage.clyapps.com";
const liveApi = "https://api.paddle.com";
const priceId = z.string().regex(/^pri_[a-z0-9]{26}$/);
const discountId = z.string().regex(/^dsc_[a-z0-9]{26}$/);
const transactionId = z.string().regex(/^txn_[a-z0-9]{26}$/);
const subscriptionId = z.string().regex(/^sub_[a-z0-9]{26}$/);
const currency = z.string().regex(/^[A-Z]{3}$/);
const amount = z.string().regex(/^[1-9][0-9]{0,11}$/);
const taxMode = z.enum(["internal", "external"]);
const settingsSchema = z.object({
  ownerUserId: z.string().min(1),
  driveId: z.string().min(1),
  apiKey: z.string().regex(/^pdl_live_apikey_[a-z0-9]{26}_[a-zA-Z0-9]{22}_[a-zA-Z0-9]{3}$/),
  clientToken: z.string().startsWith("live_").min(6),
  webhookSecret: z.string().min(1),
  priceId,
  discountId,
  currency,
  amount,
  taxMode,
});

export function liveGoSettings(env: Env, requestUrl: string) {
  if (env.PADDLE_LIVE_GO_BETA_ENABLED !== "true" || new URL(env.BETTER_AUTH_URL).origin !== liveOrigin ||
    new URL(requestUrl).origin !== liveOrigin) return null;
  const parsed = settingsSchema.safeParse({
    ownerUserId: env.PADDLE_LIVE_GO_BETA_OWNER_USER_ID,
    driveId: env.PADDLE_LIVE_GO_BETA_DRIVE_ID,
    apiKey: env.PADDLE_LIVE_GO_BETA_API_KEY,
    clientToken: env.PADDLE_LIVE_GO_BETA_CLIENT_TOKEN,
    webhookSecret: env.PADDLE_LIVE_GO_BETA_WEBHOOK_SECRET,
    priceId: env.PADDLE_LIVE_GO_BETA_PRICE_ID,
    discountId: env.PADDLE_LIVE_GO_BETA_DISCOUNT_ID,
    currency: env.PADDLE_LIVE_GO_BETA_CURRENCY,
    amount: env.PADDLE_LIVE_GO_BETA_UNIT_AMOUNT,
    taxMode: env.PADDLE_LIVE_GO_BETA_TAX_MODE,
  });
  if (!parsed.success || parsed.data.webhookSecret === env.PADDLE_SANDBOX_WEBHOOK_SECRET) return null;
  return parsed.data;
}

export type LiveGoSettings = NonNullable<ReturnType<typeof liveGoSettings>>;

const catalogPrice = z.object({ data: z.object({
  id: priceId,
  status: z.literal("active"),
  type: z.literal("standard"),
  tax_mode: taxMode,
  billing_cycle: z.object({ interval: z.literal("year"), frequency: z.literal(1) }),
  unit_price: z.object({ amount, currency_code: currency }),
  unit_price_overrides: z.array(z.unknown()).length(0),
  trial_period: z.null(),
}) });
const discountTerms = z.object({
  id: discountId,
  status: z.literal("active"),
  mode: z.literal("standard"),
  enabled_for_checkout: z.literal(false),
  type: z.literal("percentage"),
  amount: z.string().regex(/^100(?:\.0+)?$/),
  recur: z.literal(false),
  maximum_recurring_intervals: z.null(),
  restrict_to: z.tuple([priceId]),
  expires_at: z.iso.datetime({ offset: true }).nullable(),
});
const catalogDiscount = z.object({ data: discountTerms });

async function requestLive(path: string, apiKey: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${liveApi}${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Paddle-Version": "1" },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
    signal: AbortSignal.timeout(3_000),
  });
  if (!response.ok) throw new Error("paddle_live_request_failed");
  return response.json();
}

export async function liveGoCatalogMatches(settings: LiveGoSettings) {
  const [priceResponse, discountResponse] = await Promise.all([
    requestLive(`/prices/${settings.priceId}`, settings.apiKey),
    requestLive(`/discounts/${settings.discountId}`, settings.apiKey),
  ]);
  const price = catalogPrice.safeParse(priceResponse);
  const discount = catalogDiscount.safeParse(discountResponse);
  return price.success && discount.success && price.data.data.id === settings.priceId &&
    price.data.data.tax_mode === settings.taxMode && price.data.data.unit_price.amount === settings.amount &&
    price.data.data.unit_price.currency_code === settings.currency &&
    discount.data.data.id === settings.discountId && discount.data.data.restrict_to[0] === settings.priceId &&
    (!discount.data.data.expires_at || Date.parse(discount.data.data.expires_at) > Date.now());
}

export const liveGoTransaction = z.object({
  id: transactionId,
  origin: z.literal("api"),
  collection_mode: z.literal("automatic"),
  status: z.enum(["draft", "ready", "completed"]),
  subscription_id: subscriptionId.nullable(),
  currency_code: currency,
  discount_id: discountId,
  items: z.tuple([z.object({ price: z.object({
    id: priceId, unit_price: z.object({ amount, currency_code: currency }), tax_mode: taxMode,
  }), quantity: z.literal(1) })]),
  details: z.object({ totals: z.object({
    currency_code: currency,
    discount: amount,
    total: z.literal("0"),
    grand_total: z.literal("0"),
    balance: z.literal("0"),
    credit: z.literal("0"),
  }) }),
  custom_data: z.object({ samepage_live_go_beta: z.uuid() }),
});

const transactionEnvelope = z.object({ data: liveGoTransaction });
const transactionReference = z.object({ data: z.object({ id: transactionId }) });

export function liveGoTransactionMatches(
  transaction: z.infer<typeof liveGoTransaction>, settings: LiveGoSettings, intent: string,
) {
  const [{ price }] = transaction.items;
  return transaction.custom_data.samepage_live_go_beta === intent && transaction.discount_id === settings.discountId &&
    transaction.currency_code === settings.currency && transaction.details.totals.currency_code === settings.currency &&
    price.id === settings.priceId && price.unit_price.amount === settings.amount &&
    price.unit_price.currency_code === settings.currency && price.tax_mode === settings.taxMode;
}

export async function createLiveGoTransaction(settings: LiveGoSettings, intent: string) {
  const response = await requestLive("/transactions", settings.apiKey, {
    collection_mode: "automatic",
    currency_code: settings.currency,
    discount_id: settings.discountId,
    items: [{ price_id: settings.priceId, quantity: 1 }],
    custom_data: { samepage_live_go_beta: intent },
  });
  return {
    id: transactionReference.parse(response).data.id,
    checkout: transactionEnvelope.safeParse(response),
  };
}

export async function readLiveGoTransaction(settings: LiveGoSettings, id: string) {
  const response = await requestLive(`/transactions/${id}?include=discount`, settings.apiKey);
  const related = z.object({ data: z.object({ discount: discountTerms }) }).safeParse(response);
  if (!related.success || related.data.data.discount.id !== settings.discountId ||
    related.data.data.discount.restrict_to[0] !== settings.priceId) {
    throw new Error("paddle_live_discount_unverified");
  }
  return transactionEnvelope.safeParse(response);
}

const subscription = z.object({ data: z.object({
  id: subscriptionId,
  status: z.string(),
  next_transaction: z.null(),
  current_billing_period: z.object({ ends_at: z.iso.datetime({ offset: true }) }).nullable(),
  scheduled_change: z.object({ action: z.string(), effective_at: z.iso.datetime({ offset: true }) }).nullable(),
}) });

export async function liveGoRenewalCanceled(settings: LiveGoSettings, id: string) {
  const result = subscription.safeParse(await requestLive(`/subscriptions/${id}?include=next_transaction`, settings.apiKey));
  if (!result.success || result.data.data.id !== id) return false;
  const { status, scheduled_change, current_billing_period } = result.data.data;
  return status === "canceled" || (status === "active" && scheduled_change?.action === "cancel" &&
    current_billing_period !== null && Date.parse(scheduled_change.effective_at) === Date.parse(current_billing_period.ends_at));
}
