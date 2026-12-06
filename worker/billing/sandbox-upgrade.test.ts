import { setupNetwork } from "@msw/cloudflare";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { http, HttpResponse } from "msw";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import type { Env } from "../env";
import worker from "../index";
import { registerWithPassword } from "../test/auth";

const api = "https://sandbox-api.paddle.com";
const go = `pri_${"a".repeat(26)}`;
const transaction = `txn_${"d".repeat(26)}`;
const subscription = `sub_${"e".repeat(26)}`;
const secret = "fixture-sandbox-webhook-secret";
const sandbox: Partial<Env> = {
  PADDLE_SANDBOX_API_KEY: "fixture-sandbox-api-key",
  PADDLE_SANDBOX_CLIENT_TOKEN: "test_fixture-token",
  PADDLE_SANDBOX_WEBHOOK_SECRET: secret,
  PADDLE_SANDBOX_GO_PRICE_ID: go,
  PADDLE_SANDBOX_PLUS_PRICE_ID: `pri_${"b".repeat(26)}`,
  PADDLE_SANDBOX_PRO_PRICE_ID: `pri_${"c".repeat(26)}`,
};
const network = setupNetwork();
let otp: string;
let intent: string;
let providerCalls: number;
let priceAmount: string;
let rejectCreation: "unknown" | "definitive" | null;

beforeAll(() => network.enable());
afterAll(() => network.disable());
beforeEach(async () => {
  await env.DB.prepare("DELETE FROM paddle_sandbox_upgrades").run();
  otp = "";
  intent = "";
  providerCalls = 0;
  priceAmount = "9900";
  rejectCreation = null;
  network.use(
    http.post("https://api.resend.com/emails", async ({ request }) => {
      const body = await request.json() as { text: string };
      otp = body.text.match(/验证码：([0-9]{6})/)?.[1] ?? "";
      return HttpResponse.json({ id: crypto.randomUUID() });
    }),
    http.get(`${api}/prices/${go}`, () => HttpResponse.json({ data: {
      id: go, status: "active", tax_mode: "internal", billing_cycle: { interval: "year", frequency: 1 },
      unit_price: { amount: priceAmount, currency_code: "CNY" }, unit_price_overrides: [], trial_period: null,
    } })),
    http.post(`${api}/transactions`, async ({ request }) => {
      providerCalls++;
      const data = await request.json() as { custom_data: { samepage_sandbox_upgrade: string } };
      intent = data.custom_data.samepage_sandbox_upgrade;
      expect(data).toMatchObject({ items: [{ price_id: go, quantity: 1 }], currency_code: "CNY", collection_mode: "automatic" });
      if (rejectCreation === "unknown") return HttpResponse.error();
      if (rejectCreation === "definitive") return HttpResponse.json({ error: {} }, { status: 400 });
      return HttpResponse.json({ data: { id: transaction } });
    }),
  );
});
afterEach(() => network.resetHandlers());

async function call(path: string, init?: RequestInit, overrides: Partial<Env> = {}) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(`https://same-page.test${path}`, init), { ...env, ...sandbox, ...overrides }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

async function identity() {
  const email = `${crypto.randomUUID()}@example.test`;
  const { cookie } = await registerWithPassword({ callWorker: call, email, latestOtp: () => otp });
  const user = await env.DB.prepare("SELECT id FROM user WHERE email = ?").bind(email).first<{ id: string }>();
  return { cookie, id: user!.id };
}

async function fixture() {
  const owner = await identity();
  const created = await call("/api/choirs", { method: "POST", headers: { cookie: owner.cookie, "content-type": "application/json" },
    body: JSON.stringify({ name: "试用云盘", displayName: "拥有者" }) });
  expect(created.status).toBe(201);
  const { choirId } = await created.json() as { choirId: string };
  const start = (user = owner, overrides?: Partial<Env>) => call(`/api/choirs/${choirId}/billing/sandbox-upgrade`, {
    method: "POST", headers: { cookie: user.cookie, "x-same-page-owner-user-id": user.id, "content-type": "application/json" },
    body: JSON.stringify({ plan: "go" }),
  }, overrides);
  return { choirId, start, owner };
}

async function sendCompletion(total = "9900", { tampered = false, stale = false } = {}) {
  const body = JSON.stringify({ event_type: "transaction.completed", data: {
    id: transaction, status: "completed", subscription_id: subscription, currency_code: "CNY",
    custom_data: { samepage_sandbox_upgrade: intent }, items: [{ price: { id: go }, quantity: 1 }],
    details: { totals: { total } },
  } });
  const ts = String(Math.floor(Date.now() / 1000) - (stale ? 60 : 0));
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const hmac = await crypto.subtle.sign("HMAC", key, encoder.encode(`${ts}:${body}`));
  const hex = Array.from(new Uint8Array(hmac), byte => byte.toString(16).padStart(2, "0")).join("");
  return call("/api/billing/paddle/sandbox-webhook", { method: "POST", headers: { "Paddle-Signature": `ts=${ts};h1=${hex}` },
    body: tampered ? `${body} ` : body });
}

it("accepts a single owner checkout and grants the selected plan once on a matching verified completion", async () => {
  const { start, owner, choirId } = await fixture();
  expect((await start(await identity())).status).toBe(403);
  expect((await start(owner, { BETTER_AUTH_URL: "https://samepage.clyapps.com" })).status).toBe(404);
  const starts = await Promise.all([start(), start()]);
  expect(starts.some(response => response.status === 201)).toBe(true);
  expect(providerCalls).toBe(1);
  expect(await (await start()).json()).toEqual({ clientToken: "test_fixture-token", transactionId: transaction });
  expect((await sendCompletion("9900", { tampered: true })).status).toBe(403);
  expect((await sendCompletion("9900", { stale: true })).status).toBe(403);
  const usage = () => call(`/api/choirs/${choirId}/usage`, { headers: { cookie: owner.cookie } }).then(response => response.json());
  expect(await usage()).toMatchObject({ plan: "free", limitBytes: 52_428_800, memberLimit: 5, scoreLimit: 10 });
  expect((await sendCompletion()).status).toBe(200);
  expect((await sendCompletion()).status).toBe(200);
  expect(await usage()).toMatchObject({ plan: "configured", limitBytes: 5 * 1024 ** 3, memberLimit: 25, scoreLimit: null });
  expect((await start()).status).toBe(409);
  expect(providerCalls).toBe(1);
});

it("checks the provider catalog and leaves a mismatched paid amount for review", async () => {
  const { start, owner, choirId } = await fixture();
  priceAmount = "9999";
  expect((await start()).status).toBe(502);
  expect(providerCalls).toBe(0);
  priceAmount = "9900";
  rejectCreation = "definitive";
  expect(await (await start()).json()).toEqual({ error: "sandbox_checkout_rejected" });
  rejectCreation = null;
  expect((await start()).status).toBe(201);
  expect((await sendCompletion("9899")).status).toBe(200);
  const status = await call(`/api/choirs/${choirId}/usage`, { headers: { cookie: owner.cookie } });
  expect(await status.json()).toMatchObject({ sandboxUpgrade: { state: "review", selected: "go" } });
  expect(await env.DB.prepare("SELECT plan FROM choirs WHERE id = ?").bind(choirId).first()).toEqual({ plan: "free" });
});

it("does not recreate a transaction after an uncertain provider response", async () => {
  const { start } = await fixture();
  rejectCreation = "unknown";
  expect((await start()).status).toBe(502);
  expect((await start()).status).toBe(409);
  expect(providerCalls).toBe(1);
});

it("offers a storage upgrade for an existing configured drive and preserves its higher member limit", async () => {
  const { start, owner, choirId } = await fixture();
  await env.DB.prepare("UPDATE choirs SET plan = 'configured', score_limit = NULL, member_limit = 100 WHERE id = ?")
    .bind(choirId).run();
  const usage = () => call(`/api/choirs/${choirId}/usage`, { headers: { cookie: owner.cookie } }).then(response => response.json());
  expect(await usage()).toMatchObject({ sandboxUpgrade: { state: "eligible", offers: ["go", "plus", "pro"] } });
  expect((await start()).status).toBe(201);
  expect((await sendCompletion()).status).toBe(200);
  expect(await usage()).toMatchObject({ memberLimit: 100, limitBytes: 5 * 1024 ** 3, sandboxUpgrade: { state: "active" } });
});
