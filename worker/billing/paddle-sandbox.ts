import { z } from "zod";
import type { Env } from "../env";
import { requestSandbox } from "./paddle-request";

const priceId = z.string().regex(/^pri_[a-z0-9]{26}$/);
const transactionId = z.string().regex(/^txn_[a-z0-9]{26}$/);
const subscriptionId = z.string().regex(/^sub_[a-z0-9]{26}$/);
const sandboxSettings = z.object({
  apiKey: z.string().min(1),
  clientToken: z.string().startsWith("test_"),
  webhookSecret: z.string().min(1),
  prices: z.object({ go: priceId, plus: priceId, pro: priceId }),
}).refine(({ prices }) => new Set(Object.values(prices)).size === 3);

export function paddleSandboxSettings(env: Env) {
  // Every authenticated production entry keeps the same billing policy.
  const host = new URL(env.BETTER_AUTH_URL).hostname;
  const primaryHost = new URL(env.CONNECTION_PRIMARY_ORIGIN ?? env.BETTER_AUTH_URL).hostname;
  if (primaryHost === "samepage.clyapps.com" || host === "samepage.clyapps.com" || host === "samepage-alt.clyapps.com") return null;
  const settings = sandboxSettings.safeParse({
    apiKey: env.PADDLE_SANDBOX_API_KEY,
    clientToken: env.PADDLE_SANDBOX_CLIENT_TOKEN,
    webhookSecret: env.PADDLE_SANDBOX_WEBHOOK_SECRET,
    prices: { go: env.PADDLE_SANDBOX_GO_PRICE_ID, plus: env.PADDLE_SANDBOX_PLUS_PRICE_ID, pro: env.PADDLE_SANDBOX_PRO_PRICE_ID },
  });
  return settings.success ? settings.data : null;
}

const catalogPrice = z.object({ data: z.object({
  id: priceId,
  status: z.literal("active"),
  tax_mode: z.literal("internal"),
  billing_cycle: z.object({ interval: z.literal("year"), frequency: z.literal(1) }),
  unit_price: z.object({ amount: z.string(), currency_code: z.literal("CNY") }),
  unit_price_overrides: z.array(z.unknown()).length(0),
  trial_period: z.null(),
}) });

export async function matchesSandboxPrice(apiKey: string, id: string, amount: string) {
  const result = catalogPrice.safeParse(await requestSandbox(`/prices/${id}`, apiKey));
  return result.success && result.data.data.id === id && result.data.data.unit_price.amount === amount;
}

const transactionResponse = z.object({ data: z.object({ id: transactionId }) });

export async function createSandboxTransaction(apiKey: string, price: string, intent: string) {
  const response = await requestSandbox("/transactions", apiKey, {
    collection_mode: "automatic",
    currency_code: "CNY",
    items: [{ price_id: price, quantity: 1 }],
    custom_data: { samepage_sandbox_upgrade: intent },
  });
  return transactionResponse.parse(response).data.id;
}

export const paddleEvent = z.object({
  event_type: z.string(),
  data: z.object({ custom_data: z.object({ samepage_sandbox_upgrade: z.string().optional() }).nullish() }).optional(),
});
export const completedSandboxTransaction = z.object({
  data: z.object({
    id: transactionId,
    subscription_id: subscriptionId,
    status: z.literal("completed"),
    currency_code: z.literal("CNY"),
    items: z.tuple([z.object({ price: z.object({ id: priceId }), quantity: z.literal(1) })]),
    details: z.object({ totals: z.object({ total: z.string().regex(/^\d+$/) }) }),
    custom_data: z.object({ samepage_sandbox_upgrade: z.uuid() }),
  }),
});
