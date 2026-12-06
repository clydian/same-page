import { z } from "zod";
import type { Env } from "../env";

const sandboxApi = "https://sandbox-api.paddle.com";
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
  // The production service and its backup origin never expose the sandbox flow.
  const host = new URL(env.BETTER_AUTH_URL).hostname;
  if (host === "samepage.clyapps.com" || host === "samepage-alt.clyapps.com") return null;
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

function paddleRequest(path: string, apiKey: string, body?: unknown) {
  return fetch(`${sandboxApi}${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Paddle-Version": "1" },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
    signal: AbortSignal.timeout(8_000),
  });
}

export async function matchesSandboxPrice(apiKey: string, id: string, amount: string) {
  const response = await paddleRequest(`/prices/${id}`, apiKey);
  if (!response.ok) return false;
  const result = catalogPrice.safeParse(await response.json());
  return result.success && result.data.data.id === id && result.data.data.unit_price.amount === amount;
}

const transactionResponse = z.object({ data: z.object({ id: transactionId }) });

type TransactionCreation = { outcome: "created"; id: string } | { outcome: "rejected" | "unknown" };

export async function createSandboxTransaction(apiKey: string, price: string, intent: string): Promise<TransactionCreation> {
  const response = await paddleRequest("/transactions", apiKey, {
    collection_mode: "automatic",
    currency_code: "CNY",
    items: [{ price_id: price, quantity: 1 }],
    custom_data: { samepage_sandbox_upgrade: intent },
  });
  if (!response.ok) return { outcome: [400, 401, 403, 404, 422].includes(response.status) ? "rejected" : "unknown" };
  const result = transactionResponse.safeParse(await response.json());
  return result.success ? { outcome: "created", id: result.data.data.id } : { outcome: "unknown" };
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

export async function verifyPaddleSignature(raw: ArrayBuffer, header: string, secret: string, now = Date.now()) {
  const parts = header.split(";").map(part => part.trim());
  const timestamps = parts.filter(part => part.startsWith("ts="));
  if (timestamps.length !== 1 || !/^ts=\d{10}$/.test(timestamps[0])) return false;
  const timestamp = timestamps[0].slice(3);
  if (Math.abs(Math.floor(now / 1_000) - Number(timestamp)) > 5) return false;
  const signatures = parts.filter(part => /^h1=[a-f\d]{64}$/i.test(part));
  if (signatures.length === 0) return false;
  const encoder = new TextEncoder();
  const prefix = encoder.encode(`${timestamp}:`);
  const payload = new Uint8Array(prefix.length + raw.byteLength);
  payload.set(prefix);
  payload.set(new Uint8Array(raw), prefix.length);
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  for (const signature of signatures) {
    const bytes = Uint8Array.from(signature.slice(3).match(/../g)!, hex => Number.parseInt(hex, 16));
    if (await crypto.subtle.verify("HMAC", key, bytes, payload)) return true;
  }
  return false;
}
