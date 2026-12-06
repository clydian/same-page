import { setupNetwork } from "@msw/cloudflare";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { http, HttpResponse } from "msw";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { provisionChoir } from "../choirs/provision";
import type { Env } from "../env";
import worker from "../index";
import { registerWithPassword } from "../test/auth";

const origin = "https://samepage.clyapps.com";
const api = "https://api.paddle.com";
const priceId = `pri_${"a".repeat(26)}`;
const discountId = `dsc_${"b".repeat(26)}`;
const transactionId = `txn_${"c".repeat(26)}`;
const subscriptionId = `sub_${"d".repeat(26)}`;
const otherDiscount = `dsc_${"e".repeat(26)}`;
const liveSecret = "synthetic-live-webhook";
const sandboxSecret = "synthetic-sandbox-webhook";
const price = { id: priceId, status: "active", type: "standard", tax_mode: "internal",
  billing_cycle: { interval: "year", frequency: 1 }, unit_price: { amount: "9900", currency_code: "CNY" },
  unit_price_overrides: [], trial_period: null };
const discount = { id: discountId, status: "active", mode: "standard", enabled_for_checkout: false,
  type: "percentage", amount: "100.00", recur: false, maximum_recurring_intervals: null,
  restrict_to: [priceId], expires_at: null };

const network = setupNetwork();
let otp: string;
let intent: string;
let providerPosts: number;
let providerReads: number;
let verifiedDiscount: string;
let completed: boolean;
let rejectCreation: boolean;
let endsAt: string;
let renewalCanceled: boolean;

function transaction(status: "draft" | "completed", appliedDiscount = discountId, total = "0") {
  return {
    id: transactionId, origin: "api", collection_mode: "automatic", status, currency_code: "CNY",
    subscription_id: status === "completed" ? subscriptionId : null, discount_id: appliedDiscount,
    custom_data: { samepage_live_go_beta: intent }, items: [{ price, quantity: 1 }],
    details: { totals: { currency_code: "CNY", discount: "9900", total, grand_total: total, balance: "0", credit: "0" } },
  };
}

beforeAll(() => network.enable());
afterAll(() => network.disable());
beforeEach(async () => {
  await env.DB.prepare("DELETE FROM paddle_live_go_beta_upgrades").run();
  otp = ""; intent = ""; providerPosts = 0; providerReads = 0; verifiedDiscount = discountId;
  completed = false; rejectCreation = false; renewalCanceled = false;
  endsAt = new Date(Date.now() + 365 * 24 * 60 * 60_000).toISOString();
  network.use(
    http.post("https://api.resend.com/emails", async ({ request }) => {
      const body = await request.json() as { text: string };
      otp = body.text.match(/验证码：([0-9]{6})/)?.[1] ?? "";
      return HttpResponse.json({ id: crypto.randomUUID() });
    }),
    http.get(`${api}/prices/${priceId}`, () => HttpResponse.json({ data: price })),
    http.get(`${api}/discounts/${discountId}`, () => HttpResponse.json({ data: discount })),
    http.post(`${api}/transactions`, async ({ request }) => {
      providerPosts++;
      const body = await request.json() as { custom_data: { samepage_live_go_beta: string } };
      intent = body.custom_data.samepage_live_go_beta;
      expect(body).toEqual({ collection_mode: "automatic", currency_code: "CNY", discount_id: discountId,
        items: [{ price_id: priceId, quantity: 1 }], custom_data: { samepage_live_go_beta: intent } });
      return rejectCreation ? HttpResponse.error() : HttpResponse.json({ data: transaction("draft") });
    }),
    http.get(`${api}/transactions/${transactionId}`, ({ request }) => {
      providerReads++;
      expect(new URL(request.url).searchParams.get("include")).toBe("discount");
      return HttpResponse.json({ data: { ...transaction(completed ? "completed" : "draft", verifiedDiscount), discount } });
    }),
    http.get(`${api}/subscriptions/${subscriptionId}`, ({ request }) => {
      expect(new URL(request.url).searchParams.get("include")).toBe("next_transaction");
      return HttpResponse.json({ data: {
        id: subscriptionId, status: "active",
        next_transaction: renewalCanceled ? null : { billing_period: { starts_at: endsAt } },
        current_billing_period: { ends_at: endsAt },
        scheduled_change: renewalCanceled ? { action: "cancel", effective_at: endsAt } : null,
      } });
    }),
  );
});
afterEach(() => network.resetHandlers());

async function call(path: string, init?: RequestInit, settings: Partial<Env> = {}, requestOrigin = origin) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(`${requestOrigin}${path}`, init), {
    ...env, BETTER_AUTH_URL: origin, ...settings,
  }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

async function identity() {
  const email = `${crypto.randomUUID()}@example.test`;
  const { cookie } = await registerWithPassword({ callWorker: call, email, latestOtp: () => otp });
  const { id } = (await env.DB.prepare("SELECT id FROM user WHERE email = ?").bind(email).first<{ id: string }>())!;
  return { cookie, id };
}

async function fixture() {
  const owner = await identity();
  const provision = (userId: string, freeTrial = true) => provisionChoir({ binding: env.DB, ownerUserId: userId, ownerDisplayName: "测试",
    inviteSecret: env.INVITE_SECRET, choirName: "零元验收云盘", freeTrial });
  const { choirId } = await provision(owner.id);
  const settings: Partial<Env> = {
    PADDLE_LIVE_GO_BETA_ENABLED: "true",
    PADDLE_LIVE_GO_BETA_OWNER_USER_ID: owner.id,
    PADDLE_LIVE_GO_BETA_DRIVE_ID: choirId,
    PADDLE_LIVE_GO_BETA_API_KEY: ["pdl", "live", "apikey", "z".repeat(26), "Z".repeat(22), "000"].join("_"),
    PADDLE_LIVE_GO_BETA_WEBHOOK_SECRET: liveSecret,
    PADDLE_LIVE_GO_BETA_CLIENT_TOKEN: "live_synthetic",
    PADDLE_LIVE_GO_BETA_PRICE_ID: priceId, PADDLE_LIVE_GO_BETA_DISCOUNT_ID: discountId,
    PADDLE_LIVE_GO_BETA_CURRENCY: "CNY", PADDLE_LIVE_GO_BETA_UNIT_AMOUNT: "9900", PADDLE_LIVE_GO_BETA_TAX_MODE: "internal",
    PADDLE_SANDBOX_WEBHOOK_SECRET: sandboxSecret,
  };
  const billing = (drive = choirId) => `/api/choirs/${drive}/billing/live-go-beta`;
  const headers = { cookie: owner.cookie, "x-same-page-owner-user-id": owner.id };
  const start = (overrides?: Partial<Env>, requestOrigin?: string) => call(billing(), { method: "POST", headers },
    { ...settings, ...overrides }, requestOrigin);
  const usage = (drive = choirId, overrides?: Partial<Env>) => call(`/api/choirs/${drive}/usage`, { headers },
    { ...settings, ...overrides }).then(response => response.json());
  const renewal = () => call(`${billing()}/renewal`, { headers }, settings);
  async function sendCompletion(appliedDiscount = discountId, total = "0", secret = liveSecret) {
    const body = JSON.stringify({ event_type: "transaction.completed", data: transaction("completed", appliedDiscount, total) });
    const ts = String(Math.floor(Date.now() / 1_000));
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${ts}:${body}`));
    const hex = Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, "0")).join("");
    return call("/api/billing/paddle/live-go-beta-webhook", { method: "POST", body,
      headers: { "Paddle-Signature": `ts=${ts};h1=${hex}` } }, settings);
  }
  return { owner, choirId, settings, billing, headers, start, usage, provision, sendCompletion, renewal };
}

it("keeps the offer closed by default and requires the configured account, cloud drive, and live origin", async () => {
  const f = await fixture();
  const otherUser = await identity();
  const { choirId: otherDrive } = await f.provision(f.owner.id, false);
  await env.DB.prepare("INSERT INTO memberships (id, choir_id, user_id, display_name, status) VALUES (?, ?, ?, '成员', 'active')")
    .bind(crypto.randomUUID(), f.choirId, otherUser.id).run();
  expect(await f.usage(f.choirId, { PADDLE_LIVE_GO_BETA_ENABLED: undefined })).not.toHaveProperty("liveGoBeta");
  expect(await f.usage(otherDrive)).not.toHaveProperty("liveGoBeta");
  const memberUsage = await call(`/api/choirs/${f.choirId}/usage`, { headers: { cookie: otherUser.cookie } }, f.settings);
  expect(await memberUsage.json()).not.toHaveProperty("liveGoBeta");
  expect((await f.start({ PADDLE_LIVE_GO_BETA_ENABLED: undefined })).status).toBe(404);
  expect((await f.start({ PADDLE_LIVE_GO_BETA_WEBHOOK_SECRET: sandboxSecret })).status).toBe(404);
  expect((await f.start({ PADDLE_LIVE_GO_BETA_CLIENT_TOKEN: "test_synthetic" })).status).toBe(404);
  expect((await f.start({}, "https://samepage-alt.clyapps.com")).status).toBe(404);
  expect((await call(f.billing(otherDrive), { method: "POST", headers: f.headers }, f.settings)).status).toBe(404);
  const wrong = await call(f.billing(), { method: "POST", headers: { ...f.headers, cookie: otherUser.cookie } }, f.settings);
  expect(wrong.status).toBe(404);
  expect(providerPosts).toBe(0);
});

it("requires both signed and authoritative zero-total transactions and grants just the reserved Drive once", async () => {
  const f = await fixture();
  const { choirId: otherDrive } = await f.provision(f.owner.id, false);
  expect(await f.usage()).toMatchObject({ liveGoBeta: "eligible", plan: "free", memberLimit: 5 });
  const responses = await Promise.all([f.start(), f.start()]);
  expect(responses.map(response => response.status)).toContain(201);
  expect(providerPosts).toBe(1);
  const reopened = await f.start();
  expect(await reopened.json()).toEqual({ transactionId, clientToken: "live_synthetic" });
  expect((await f.sendCompletion(discountId, "0", sandboxSecret)).status).toBe(403);
  expect((await f.sendCompletion(otherDiscount)).status).toBe(409);
  expect((await f.sendCompletion(discountId, "9900")).status).toBe(409);
  expect((await f.sendCompletion()).status).toBe(502);
  completed = true;
  verifiedDiscount = otherDiscount;
  expect((await f.sendCompletion()).status).toBe(502);
  expect(await f.usage()).toMatchObject({ plan: "free", liveGoBeta: "ready" });
  verifiedDiscount = discountId;
  expect((await f.sendCompletion()).status).toBe(200);
  const first = await env.DB.prepare("SELECT state, completed_at FROM paddle_live_go_beta_upgrades").first();
  expect(first).toMatchObject({ state: "active" });
  const reads = providerReads;
  expect((await f.sendCompletion()).status).toBe(200);
  expect(providerReads).toBe(reads);
  expect(await env.DB.prepare("SELECT state, completed_at FROM paddle_live_go_beta_upgrades").first()).toEqual(first);
  expect(await f.usage()).toMatchObject({ plan: "configured", liveGoBeta: "active", limitBytes: 5 * 1024 ** 3, memberLimit: 25, scoreLimit: null });
  expect(await f.usage(otherDrive)).toMatchObject({ plan: "configured", limitBytes: 1024 ** 3, memberLimit: null });
  expect(await (await f.renewal()).json()).toEqual({ canceled: false });
  renewalCanceled = true;
  expect(await (await f.renewal()).json()).toEqual({ canceled: true });
});

it("blocks public or recurring discounts and reserves uncertain checkout creation without another POST", async () => {
  const f = await fixture();
  network.use(http.get(`${api}/discounts/${discountId}`, () =>
    HttpResponse.json({ data: { ...discount, enabled_for_checkout: true } })));
  expect((await f.start()).status).toBe(502);
  network.use(http.get(`${api}/discounts/${discountId}`, () =>
    HttpResponse.json({ data: { ...discount, recur: true } })));
  expect((await f.start()).status).toBe(502);
  expect(providerPosts).toBe(0);
  network.use(http.get(`${api}/discounts/${discountId}`, () => HttpResponse.json({ data: discount })));
  rejectCreation = true;
  expect((await f.start()).status).toBe(502);
  rejectCreation = false;
  expect((await f.start()).status).toBe(409);
  expect(providerPosts).toBe(1);
  expect(await f.usage()).toMatchObject({ plan: "free", liveGoBeta: "creating" });
});
