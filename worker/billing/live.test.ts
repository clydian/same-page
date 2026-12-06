import { setupNetwork } from "@msw/cloudflare";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { http, HttpResponse } from "msw";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { provisionChoir } from "../choirs/provision";
import type { Env } from "../env";
import worker from "../index";
import { cookieFrom, registerWithPassword, signInWithPassword } from "../test/auth";

const origin = "https://samepage.clyapps.com";
const api = "https://api.paddle.com";
const go = `pri_${"a".repeat(26)}`;
const plus = `pri_${"b".repeat(26)}`;
const productId = `pro_${"c".repeat(26)}`;
const discountId = `dsc_${"d".repeat(26)}`;
const customerId = `ctm_${"e".repeat(26)}`;
const liveSecret = "synthetic-live-webhook";
const sandboxSecret = "synthetic-sandbox-webhook";
const offer = (priceId: string, amount: string) => ({ priceId, amount, currency: "CNY", taxMode: "internal" });
const settings: Partial<Env> = {
  PADDLE_LIVE_API_KEY: ["pdl", "live", "apikey", "z".repeat(26), "Z".repeat(22), "000"].join("_"),
  PADDLE_LIVE_WEBHOOK_SECRET: liveSecret, PADDLE_LIVE_CLIENT_TOKEN: "live_synthetic",
  PADDLE_LIVE_CATALOG: JSON.stringify({ go: { priceId: go }, plus: offer(plus, "19900") }),
  PADDLE_SANDBOX_WEBHOOK_SECRET: sandboxSecret,
};
function price(id: string) {
  return { id, product_id: productId, status: "active", type: "standard", tax_mode: id === go ? "external" : "internal",
    billing_cycle: { interval: "year", frequency: 1 }, quantity: { minimum: 1, maximum: 1 },
    unit_price: id === go ? { amount: "1900", currency_code: "USD" } : { amount: "19900", currency_code: "CNY" },
    unit_price_overrides: id === go ? [{ country_codes: ["CN"], unit_price: { amount: "9900", currency_code: "CNY" } }] : [],
    trial_period: null };
}
type Order = {
  id: string; intent: string; price: string; sub: string;
  status: "draft" | "ready" | "completed" | "canceled"; origin: "api" | "subscription_recurring";
  discount: number; captured: number | null; discountMatches: boolean; refund: number;
  country?: string; currency?: string; subtotal?: number; tax?: number;
};
const orders = new Map<string, Order>();
const subscriptions = new Map<string, { state: string; cancelAtEnd: boolean; price: string; updated: string; currency: string }>();
const network = setupNetwork();
let providerPosts: number;
let rejectCreation: boolean;
let otp: string;
let autoConvert: boolean;
let badPreview: boolean;
let previewCountries: string[];
let period: { starts_at: string; ends_at: string };
const id = (prefix: string, n: number) => `${prefix}_${String(n).padStart(26, "0")}`;

function paddleOrder(order: Order) {
  const { status, discount } = order;
  const currency = order.currency ?? (order.price === go ? "USD" : "CNY");
  const subtotal = order.subtotal ?? Number(price(order.price).unit_price.amount);
  const total = String(subtotal - discount + (order.tax ?? 0));
  const captured = order.captured === null ? Number(total) : order.captured;
  return { id: order.id, origin: order.origin, status, currency_code: currency, collection_mode: "automatic",
    updated_at: period.starts_at,
    customer_id: ["ready", "completed"].includes(status) ? customerId : null,
    address_id: order.country ? id("add", 1) : null,
    address: order.country ? { id: id("add", 1), country_code: order.country } : undefined, subscription_id: status === "completed" ? order.sub : null,
    custom_data: { samepage_live_checkout: order.intent }, items: [{ price: price(order.price), quantity: 1 }],
    discount_id: discount ? discountId : null, billing_period: status === "completed" ? period : null,
    details: { totals: { currency_code: currency, subtotal: String(subtotal), tax: String(order.tax ?? 0),
      discount: String(discount), total, grand_total: total, balance: "0", credit: "0" } },
    payments: captured ? [{ status: "captured", amount: String(captured) }] : [],
    discount: discount ? { id: order.discountMatches ? discountId : id("dsc", 2), mode: "standard",
      type: "percentage", restrict_to: [order.price] } : null,
    adjustments: order.refund ? [{ action: "refund", status: "approved", currency_code: currency, updated_at: new Date().toISOString(), totals: { total: String(order.refund) } }] : [],
  };
}

beforeAll(() => network.enable());
afterEach(() => network.resetHandlers());
afterAll(() => network.disable());
beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM paddle_live_subscriptions"),
    env.DB.prepare("DELETE FROM rate_limits"),
  ]);
  orders.clear(); subscriptions.clear();
  providerPosts = 0; rejectCreation = false; otp = ""; autoConvert = false; badPreview = false; previewCountries = [];
  const now = Date.now();
  period = { starts_at: new Date(now - 60_000).toISOString(), ends_at: new Date(now + 365 * 86_400_000).toISOString() };
  network.use(
    http.post("https://api.resend.com/emails", async ({ request }) => {
      const body = await request.json() as { text: string };
      otp = body.text.match(/验证码：([0-9]{6})/)?.[1] ?? "";
      return HttpResponse.json({ id: crypto.randomUUID() });
    }),
    http.get(`${api}/prices/:priceId`, ({ params }) => HttpResponse.json({ data: price(String(params.priceId)) })),
    http.get(`${api}/settings/currency-conversions`, () => HttpResponse.json({ data: {
      USD: { enabled: true }, CNY: { enabled: false }, GBP: { enabled: autoConvert },
    } })),
    http.post(`${api}/transactions/preview`, async ({ request }) => {
      const data = await request.json() as { address: { country_code: string; postal_code: string } };
      const country = data.address.country_code;
      previewCountries.push(country);
      expect(data).toEqual({ items: [{ price_id: go, quantity: 1 }],
        address: { country_code: country, postal_code: country === "CN" ? "100000" : "10001" } });
      const currency = country === "CN" && !badPreview ? "CNY" : "USD";
      const subtotal = currency === "CNY" ? "9900" : "1900";
      return HttpResponse.json({ data: {
        address: data.address, currency_code: currency, details: { totals: { currency_code: currency, subtotal } },
      } });
    }),
    http.post(`${api}/transactions`, async ({ request }) => {
      providerPosts++;
      const body = await request.json() as { items: [{ price_id: string }]; custom_data: { samepage_live_checkout: string } };
      const order: Order = { id: id("txn", providerPosts), sub: id("sub", providerPosts), price: body.items[0].price_id,
        intent: body.custom_data.samepage_live_checkout, status: "draft", origin: "api",
        discount: 0, captured: null, discountMatches: true, refund: 0 };
      expect(body).toEqual({ collection_mode: "automatic", ...(order.price === go ? {} : { currency_code: "CNY" }),
        items: [{ price_id: order.price, quantity: 1 }],
        custom_data: { samepage_live_checkout: order.intent } });
      orders.set(order.id, order);
      subscriptions.set(order.sub, {
        state: "active", cancelAtEnd: false, price: order.price, updated: new Date().toISOString(), currency: order.price === go ? "USD" : "CNY",
      });
      return rejectCreation ? HttpResponse.error() : HttpResponse.json({ data: paddleOrder(order) });
    }),
    http.get(`${api}/transactions/:transactionId`, ({ params, request }) => {
      const order = orders.get(String(params.transactionId));
      if (!order) return new HttpResponse(null, { status: 404 });
      const include = new URL(request.url).searchParams.get("include");
      if (order.status === "completed") expect(include).toBe(order.price === go ? "discount,adjustments,address" : "discount,adjustments");
      else if (order.price === go) expect(include).toBe("address");
      return HttpResponse.json({ data: paddleOrder(order) });
    }),
    http.patch(`${api}/transactions/:transactionId`, ({ params }) => {
      const order = orders.get(String(params.transactionId));
      if (!order || !["draft", "ready"].includes(order.status)) return new HttpResponse(null, { status: 409 });
      order.status = "canceled";
      return HttpResponse.json({ data: paddleOrder(order) });
    }),
    http.get(`${api}/subscriptions/:subscriptionId`, ({ params }) => {
      const sub = subscriptions.get(String(params.subscriptionId));
      if (!sub) return new HttpResponse(null, { status: 404 });
      return HttpResponse.json({ data: {
        id: params.subscriptionId, customer_id: customerId, currency_code: sub.currency, collection_mode: "automatic",
        status: sub.state, updated_at: sub.updated, current_billing_period: period,
        scheduled_change: sub.cancelAtEnd ? { action: "cancel" } : null, items: [{ price: { id: sub.price }, quantity: 1 }],
        management_urls: { cancel: `https://customer-portal.paddle.com/example?action=cancel_subscription&token=synthetic` },
      } });
    }),
  );
});

async function call(path: string, init?: RequestInit, overrides: Partial<Env> = {}, requestOrigin = origin) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(`${requestOrigin}${path}`, init), {
    ...env, BETTER_AUTH_URL: origin, ...settings, ...overrides,
  }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

async function identity() {
  const email = `${crypto.randomUUID()}@example.test`;
  const { cookie } = await registerWithPassword({ callWorker: call, email, latestOtp: () => otp });
  const { id } = (await env.DB.prepare("SELECT id FROM user WHERE email = ?").bind(email).first<{ id: string }>())!;
  return { cookie, id, email };
}

async function fixture() {
  const owner = await identity();
  const { choirId } = await provisionChoir({ binding: env.DB, ownerUserId: owner.id, ownerDisplayName: "测试",
    inviteSecret: env.INVITE_SECRET, choirName: "订阅测试云盘", freeTrial: true });
  const headers = { cookie: owner.cookie, "x-same-page-owner-user-id": owner.id, "content-type": "application/json" };
  const billing = `/api/choirs/${choirId}/billing`;
  const checkout = (plan = "plus", overrides?: Partial<Env>, requestOrigin?: string) => call(`${billing}/live-checkout`,
    { method: "POST", headers, body: JSON.stringify({ plan }) }, overrides, requestOrigin);
  const usage = (overrides?: Partial<Env>) => call(`/api/choirs/${choirId}/usage`, { headers }, overrides).then(r => r.json());
  return { owner, choirId, headers, billing, checkout, usage };
}

async function notify(type: string, data: object, secret = liveSecret) {
  const ts = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({ event_type: type, data });
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${ts}:${body}`));
  const hex = Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, "0")).join("");
  return call("/api/billing/paddle/live-webhook", { method: "POST", body, headers: { "Paddle-Signature": `ts=${ts};h1=${hex}` } });
}

function complete(order: Order, secret = liveSecret) {
  order.status = "completed";
  return notify("transaction.completed", { id: order.id, subscription_id: order.sub }, secret);
}

it("provides configured plans to different Drive owners and isolates sandbox credentials and unauthorized members", async () => {
  const f = await fixture();
  const other = await fixture();
  expect(await f.usage()).toMatchObject({ billing: { status: "available", offers: [{ plan: "go" }, { plan: "plus" }] } });
  expect(await f.usage({ PADDLE_LIVE_API_KEY: undefined })).not.toHaveProperty("billing");
  expect(await f.usage({ PADDLE_LIVE_CATALOG: "bad" })).not.toHaveProperty("billing");
  expect((await f.checkout("go", { PADDLE_LIVE_CLIENT_TOKEN: "test_synthetic" })).status).toBe(404);
  expect((await f.checkout("go", {}, "https://samepage-alt.clyapps.com")).status).toBe(404);
  await env.DB.prepare("INSERT INTO memberships (id, choir_id, user_id, display_name, status) VALUES (?, ?, ?, '成员', 'active')")
    .bind(crypto.randomUUID(), f.choirId, other.owner.id).run();
  const denied = await call(`${f.billing}/live-checkout`, { method: "POST", headers: other.headers, body: '{"plan":"go"}' });
  expect(denied.status).toBe(403);
  expect((await f.checkout("pro")).status).toBe(404);
  expect((await f.checkout("go")).status).toBe(201);
  expect((await other.checkout("plus")).status).toBe(201);
  expect(providerPosts).toBe(2);
  expect(orders.get(id("txn", 2))?.price).toBe(plus);
});

it("sets up only one checkout per Drive, supports canceling a draft, and holds a reservation on an unknown result", async () => {
  const f = await fixture();
  const results = await Promise.all([f.checkout(), f.checkout()]);
  expect(results.map(r => r.status)).toContain(201);
  expect(providerPosts).toBe(1);
  expect((await f.checkout()).status).toBe(200);
  expect((await call(`${f.billing}/live-checkout/cancel`, { method: "POST", headers: f.headers })).status).toBe(204);
  rejectCreation = true;
  expect((await f.checkout("plus")).status).toBe(502);
  rejectCreation = false;
  expect((await f.checkout("plus")).status).toBe(409);
  expect(providerPosts).toBe(2);
});

it.each([0, 2500, 19900])("applies the same validated checkout to a discount of %i minor units", async discount => {
  const f = await fixture();
  const other = await fixture();
  expect((await f.checkout()).status).toBe(201);
  const order = orders.get(id("txn", 1))!;
  order.discount = discount;
  expect((await complete(order, sandboxSecret)).status).toBe(403);
  order.captured = 1;
  expect((await complete(order)).status).toBe(502);
  order.captured = null;
  if (discount) {
    order.discountMatches = false;
    expect((await complete(order)).status).toBe(502);
    order.discountMatches = true;
  }
  expect(await f.usage()).toMatchObject({ plan: "free" });
  expect((await complete(order)).status).toBe(200);
  expect((await complete(order)).status).toBe(200);
  expect(await f.usage()).toMatchObject({ plan: "configured", limitBytes: 20 * 1024 ** 3, memberLimit: 50, scoreLimit: null,
    billing: { plan: "plus", status: "active" } });
  expect(await other.usage()).toMatchObject({ plan: "free", memberLimit: 5 });
  const ledger = await env.DB.prepare("SELECT total FROM paddle_live_payments").all();
  expect(ledger.results).toEqual([{ total: String(19900 - discount) }]);
});

it("tracks paid renewal periods, refunds and provider cancellation while preserving Drive data", async () => {
  const f = await fixture();
  expect((await f.checkout()).status).toBe(201);
  const order = orders.get(id("txn", 1))!;
  expect((await complete(order)).status).toBe(200);
  const sub = subscriptions.get(order.sub)!;
  sub.cancelAtEnd = true;
  expect((await notify("subscription.updated", { id: order.sub })).status).toBe(200);
  expect(await f.usage()).toMatchObject({ billing: { status: "canceling", canManage: true, plan: "plus" } });
  const portal = await call(`${f.billing}/live-portal`, { method: "POST", headers: f.headers });
  expect(await portal.json()).toMatchObject({ url: "https://customer-portal.paddle.com/example?action=cancel_subscription" });

  sub.cancelAtEnd = false;
  sub.state = "past_due";
  expect((await notify("subscription.past_due", { id: order.sub })).status).toBe(200);
  expect(await f.usage()).toMatchObject({ billing: { status: "past_due", plan: "plus" } });

  await env.DB.prepare("UPDATE paddle_live_payments SET starts_at = ?, ends_at = ? WHERE transaction_id = ?")
    .bind(Date.now() - 120_000, Date.now() - 60_000, order.id).run();
  expect(await f.usage()).toMatchObject({ plan: "free", memberLimit: 5, scoreLimit: 10 });

  sub.state = "active";
  const renewal: Order = { ...order, id: id("txn", 99), origin: "subscription_recurring", discount: 0 };
  orders.set(renewal.id, renewal);
  expect((await complete(renewal)).status).toBe(200);
  expect(await f.usage()).toMatchObject({ plan: "configured", memberLimit: 50 });
  renewal.refund = 19900;
  expect((await notify("adjustment.updated", { id: id("adj", 1), transaction_id: renewal.id, subscription_id: order.sub })).status).toBe(200);
  expect(await f.usage()).toMatchObject({ plan: "free", memberLimit: 5, scoreLimit: 10, billing: { status: "unpaid" } });

  renewal.refund = 0;
  expect((await complete(renewal)).status).toBe(200);
  expect(await f.usage()).toMatchObject({ plan: "free", billing: { status: "unpaid" } });
  sub.state = "canceled";
  expect((await notify("subscription.canceled", { id: order.sub })).status).toBe(200);
  expect(await f.usage()).toMatchObject({ plan: "free", billing: { status: "available" } });
  expect(await env.DB.prepare("SELECT id FROM choirs WHERE id = ?").bind(f.choirId).first()).toEqual({ id: f.choirId });
});

it("previews Paddle's prices for both markets and refuses a mismatched catalog or automatic conversion before opening Go", async () => {
  const f = await fixture();
  expect(await f.usage()).toMatchObject({ billing: { offers: [
    { plan: "go", currency: "USD", amount: "1900", taxMode: "external", pricingModel: "go-country-v1" },
    { plan: "plus", currency: "CNY", amount: "19900", taxMode: "internal" },
  ] } });
  expect(await f.usage({ PADDLE_LIVE_CATALOG: JSON.stringify({ go: offer(go, "9900"), plus: offer(plus, "19900") }) }))
    .toMatchObject({ billing: { offers: [{ plan: "plus" }] } });
  autoConvert = true;
  expect((await f.checkout("go")).status).toBe(502);
  expect(previewCountries).toEqual([]);
  autoConvert = false;
  badPreview = true;
  expect((await f.checkout("go")).status).toBe(502);
  expect(previewCountries.sort()).toEqual(["CN", "US"]);
  badPreview = false;
  network.use(http.get(`${api}/prices/${go}`, () => HttpResponse.json({ data: {
    ...price(go), unit_price_overrides: [{ country_codes: ["CN", "HK"], unit_price: { amount: "9900", currency_code: "CNY" } }],
  } })));
  expect((await f.checkout("go")).status).toBe(502);
  expect(providerPosts).toBe(0);
  expect((await f.checkout("plus")).status).toBe(201);
});

it.each([
  ["CN", "CNY", 9900, 594], ["US", "USD", 1900, 169], ["HK", "USD", 1900, 0],
] as const)("settles Go at Paddle's exact %s subtotal and tax, without a client country or currency", async (country, currency, subtotal, tax) => {
  const f = await fixture();
  const placeOrder = (body: object) => call(`${f.billing}/live-checkout`, {
    method: "POST", headers: { ...f.headers, "cf-ipcountry": country === "CN" ? "US" : "CN" }, body: JSON.stringify(body),
  });
  expect((await placeOrder({ plan: "go", country: "CN", currency: "CNY" })).status).toBe(400);
  expect((await placeOrder({ plan: "go" })).status).toBe(201);
  const order = orders.get(id("txn", 1))!;
  Object.assign(order, { country, currency, subtotal, tax });
  subscriptions.get(order.sub)!.currency = currency;
  expect((await complete(order)).status).toBe(200);
  expect(await f.usage()).toMatchObject({ plan: "configured", limitBytes: 5 * 1024 ** 3, memberLimit: 25,
    billing: { plan: "go", status: "active" } });
  expect(await env.DB.prepare("SELECT total FROM paddle_live_payments").all()).toMatchObject({ results: [{ total: String(subtotal + tax) }] });
  expect(await env.DB.prepare("SELECT currency_code, settled_currency_code FROM paddle_live_subscriptions").first())
    .toMatchObject({ currency_code: "USD", settled_currency_code: currency });
  expect((await notify("subscription.updated", { id: order.sub })).status).toBe(200);
});

it("keeps the same checkout when Paddle reprices a new address and cancels a remaining stale quote", async () => {
  const f = await fixture();
  expect((await f.checkout("go")).status).toBe(201);
  const order = orders.get(id("txn", 1))!;
  Object.assign(order, { status: "ready", country: "CN", currency: "CNY", subtotal: 9900 });
  expect((await notify("transaction.ready", { id: order.id })).status).toBe(200);
  Object.assign(order, { country: "US", currency: "USD", subtotal: 1900 });
  expect((await notify("transaction.updated", { id: order.id })).status).toBe(200);
  const resumed = await f.checkout("go");
  expect(resumed.status).toBe(200);
  expect(await resumed.json()).toMatchObject({ transactionId: order.id });

  order.country = "CN";
  expect((await notify("transaction.updated", { id: order.id })).status).toBe(200);
  expect(order.status).toBe("canceled");
  expect(await f.usage()).toMatchObject({ plan: "free", billing: { status: "available" } });
  expect((await complete(order)).status).toBe(200);
  expect(await env.DB.prepare("SELECT count(*) AS count FROM paddle_live_payments").first()).toEqual({ count: 0 });
});

it("rejects a stale price even with a full discount and validates the following paid renewal", async () => {
  const f = await fixture();
  const other = await fixture();
  expect((await f.checkout("go")).status).toBe(201);
  const order = orders.get(id("txn", 1))!;
  const sub = subscriptions.get(order.sub)!;
  Object.assign(order, { country: "CN", currency: "USD", subtotal: 1900, discount: 1900 });
  expect((await complete(order)).status).toBe(502);
  Object.assign(order, { currency: "CNY", subtotal: 9800, discount: 9800 });
  sub.currency = "CNY";
  expect((await complete(order)).status).toBe(502);
  Object.assign(order, { subtotal: 9900, discount: 9900 });
  expect((await complete(order, sandboxSecret)).status).toBe(403);
  expect(await f.usage()).toMatchObject({ plan: "free" });
  expect((await complete(order)).status).toBe(200);
  expect((await complete(order)).status).toBe(200);
  expect(await other.usage()).toMatchObject({ plan: "free", memberLimit: 5 });
  expect(await env.DB.prepare("SELECT total, discount_id FROM paddle_live_payments").all())
    .toMatchObject({ results: [{ total: "0", discount_id: discountId }] });
  const renewal: Order = { ...order, id: id("txn", 99), origin: "subscription_recurring", discount: 0, tax: 594 };
  orders.set(renewal.id, renewal);
  renewal.country = "US";
  expect((await complete(renewal)).status).toBe(502);
  renewal.country = "CN";
  expect((await complete(renewal)).status).toBe(200);
  expect(await env.DB.prepare("SELECT total, discount_id FROM paddle_live_payments ORDER BY transaction_id").all())
    .toMatchObject({ results: [{ total: "0", discount_id: discountId }, { total: "10494", discount_id: null }] });
});

it.each([
  ["backup", "https://samepage-alt.clyapps.com"],
  ["backup2", "https://samepage-vps.clyapps.com"],
])("shows offers and creates one checkout through %s", async (route, entry) => {
  const f = await fixture();
  const connection = { CONNECTIONS_ENABLED: "true", CONNECTION_BACKUP_ORIGIN: "https://samepage-alt.clyapps.com",
    CONNECTION_BACKUP2_ORIGIN: "https://samepage-vps.clyapps.com" };
  const entryAuth = (path: string, init?: RequestInit) => call(path, init, { ...connection, BETTER_AUTH_URL: entry }, entry);
  const login = await signInWithPassword({ callWorker: entryAuth, email: f.owner.email });
  expect(login.status).toBe(200);
  const cookie = cookieFrom(login);
  const session = await entryAuth("/api/auth/get-session", { headers: { cookie } }).then(response => response.json<{ session: { id: string } }>());
  const headers = { ...f.headers, cookie, origin, "x-same-page-session": session.session.id, "cf-ipcountry": "US" };
  const quote = await call(`/api/_entry/${route}/pricing/market?country=US`, {
    cf: { country: "CN" }, headers: { origin, "cf-ipcountry": "US" },
  }, connection);
  expect(quote.status).toBe(200);
  expect(await quote.json()).toEqual({ market: "china" });
  const usage = await call(`/api/_entry/${route}/choirs/${f.choirId}/usage`, { headers }, connection);
  expect(await usage.json()).toMatchObject({ billing: { status: "available", offers: expect.arrayContaining([expect.objectContaining({ plan: "go" })]) } });
  const checkoutPath = `/api/_entry/${route}/choirs/${f.choirId}/billing/live-checkout`;
  const init = { method: "POST", headers, body: '{"plan":"go"}' };
  expect((await call(checkoutPath, { ...init, headers: { ...headers, origin: entry } }, connection)).status).toBe(404);
  expect(providerPosts).toBe(0);
  const checkout = await call(checkoutPath, init, connection);
  expect(checkout.status).toBe(201);
  expect(providerPosts).toBe(1);
  expect(previewCountries.sort()).toEqual(["CN", "US"]);
  const recovered = await f.checkout("go");
  expect(recovered.status).toBe(200);
  expect(await recovered.json()).toEqual(await checkout.json());
  expect(providerPosts).toBe(1);
});
