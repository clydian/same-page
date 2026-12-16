import { setupNetwork } from "@msw/cloudflare";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { http, HttpResponse } from "msw";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { catalogBillingVersion, goOneTimeTermsVersion, goPurchaseTermsVersion, goRegionalPricing, plusBillingVersion,
  plusOneTimeTermsVersion, plusRegionalPricing } from "../../src/shared/drive-paid-plans";
import { provisionChoir } from "../choirs/provision";
import type { Env } from "../env";
import worker from "../index";
import { createGuestSessionToken } from "../security/guest-session";
import { cookieFrom, registerWithPassword, signInWithPassword } from "../test/auth";

const origin = "https://samepage.clyapps.com";
const api = "https://api.paddle.com";
const go = `pri_${"a".repeat(26)}`;
const plus = `pri_${"b".repeat(26)}`;
const repricedPlus = `pri_${"h".repeat(26)}`;
const productId = `pro_${"c".repeat(26)}`;
const plusProduct = `pro_${"f".repeat(26)}`;
const legacyPlus = `pri_${"f".repeat(26)}`;
const discountId = `dsc_${"d".repeat(26)}`;
const customerId = `ctm_${"e".repeat(26)}`;
const liveSecret = "synthetic-live-webhook";
let oneTime = true;
const sandboxSecret = "synthetic-sandbox-webhook";
const goOffer = { priceId: go, productId, pricing: { base: goRegionalPricing.base, china: goRegionalPricing.china } };
const plusOffer = { priceId: plus, productId: plusProduct, pricing: { base: plusRegionalPricing.base, china: plusRegionalPricing.china } };
const repricedPlusPricing = {
  ...plusRegionalPricing, base: { ...plusRegionalPricing.base, amount: "8900" },
  china: { ...plusRegionalPricing.china, amount: "44900" },
} as const;
const liveOffers = { version: "launch", go: goOffer, plus: plusOffer };
const settings: Partial<Env> = {
  PADDLE_LIVE_API_KEY: ["pdl", "live", "apikey", "z".repeat(26), "Z".repeat(22), "000"].join("_"),
  PADDLE_LIVE_WEBHOOK_SECRET: liveSecret, PADDLE_LIVE_CLIENT_TOKEN: "live_synthetic",
  PADDLE_LIVE_OFFERS: liveOffers,
  PADDLE_SANDBOX_WEBHOOK_SECRET: sandboxSecret,
};
const regionalPrice = (id: string) => id === go ? goRegionalPricing : id === plus ? plusRegionalPricing
  : id === repricedPlus ? repricedPlusPricing : undefined;
const prepaidPrice = (id: string) => id === plus || id === repricedPlus || (id === go && oneTime);
function price(id: string) {
  const regional = regionalPrice(id);
  return { id, product_id: id === plus || id === repricedPlus ? plusProduct : productId, status: "active", type: "standard", tax_mode: regional?.taxMode ?? "internal",
    billing_cycle: prepaidPrice(id) ? null : { interval: "year", frequency: 1 }, quantity: { minimum: 1, maximum: 1 },
    unit_price: regional ? { amount: regional.base.amount, currency_code: regional.base.currency } : { amount: "19900", currency_code: "CNY" },
    unit_price_overrides: regional ? [{ country_codes: [regional.china.country], unit_price: { amount: regional.china.amount, currency_code: regional.china.currency } }] : [],
    trial_period: null };
}
type Order = {
  id: string; intent: string; price: string; sub: string;
  status: "draft" | "ready" | "paid" | "completed" | "canceled"; origin: "api" | "subscription_recurring";
  authorized?: boolean;
  method?: "card" | "wechat_pay";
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
let denyExpandedRead: boolean;
let previewCountries: string[];
let period: { starts_at: string; ends_at: string };
let beforeOrderResponse: (() => Promise<void>) | undefined;
const id = (prefix: string, n: number) => `${prefix}_${String(n).padStart(26, "0")}`;

function paddleOrder(order: Order) {
  const { status, discount } = order;
  const prepaid = prepaidPrice(order.price);
  const currency = order.currency ?? price(order.price).unit_price.currency_code;
  const subtotal = order.subtotal ?? Number(price(order.price).unit_price.amount);
  const total = String(subtotal - discount + (order.tax ?? 0));
  const captured = order.captured === null ? Number(total) : order.captured;
  return { id: order.id, origin: order.origin, status, currency_code: currency, collection_mode: "automatic",
    updated_at: period.starts_at,
    customer_id: ["ready", "completed"].includes(status) ? customerId : null,
    address_id: order.country ? id("add", 1) : null,
    address: order.country ? { id: id("add", 1), country_code: order.country } : undefined, subscription_id: status === "completed" && !prepaid ? order.sub : null,
    custom_data: { samepage_live_checkout: order.intent }, items: [{ price: price(order.price), quantity: 1 }],
    discount_id: discount ? discountId : null, billing_period: status === "completed" && !prepaid ? period : null,
    details: { totals: { currency_code: currency, subtotal: String(subtotal), tax: String(order.tax ?? 0),
      discount: String(discount), total, grand_total: total, balance: "0", credit: "0" } },
    payments: captured && (order.authorized || status === "paid" || status === "completed")
      ? [{ status: order.authorized ? "authorized" : "captured", amount: String(captured), method_details: { type: order.method ?? "card" } }] : [],
    discount: discount ? { id: order.discountMatches ? discountId : id("dsc", 2), mode: "standard",
      type: "percentage", restrict_to: [order.price] } : null,
    adjustments: order.refund ? [{ action: "refund", status: "approved", currency_code: currency, updated_at: new Date().toISOString(), totals: { total: String(order.refund) } }] : [],
  };
}

function selectionBody(plan: string) {
  return JSON.stringify(plan === "go" ? { plan, acceptTerms: oneTime ? goOneTimeTermsVersion : goPurchaseTermsVersion }
    : plan === "plus" ? { plan, acceptTerms: plusOneTimeTermsVersion } : { plan });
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
  providerPosts = 0; rejectCreation = false; otp = ""; autoConvert = false; badPreview = false; denyExpandedRead = false; previewCountries = [];
  oneTime = true;
  beforeOrderResponse = undefined;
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
      const data = await request.json() as { items: [{ price_id: string }]; address: { country_code: string; postal_code: string } };
      const country = data.address.country_code;
      const pricing = regionalPrice(data.items[0].price_id)!;
      previewCountries.push(country);
      expect(data).toEqual({ items: [{ price_id: data.items[0].price_id, quantity: 1 }],
        address: { country_code: country, postal_code: country === "CN" ? "100000" : "10001" } });
      const { currency, amount: subtotal } = country === "CN" && !badPreview ? pricing.china : pricing.base;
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
      expect(body).toEqual({ collection_mode: "automatic", ...(!regionalPrice(order.price) && { currency_code: "CNY" }),
        items: [{ price_id: order.price, quantity: 1 }],
        custom_data: { samepage_live_checkout: order.intent } });
      orders.set(order.id, order);
      subscriptions.set(order.sub, {
        state: "active", cancelAtEnd: false, price: order.price, updated: new Date().toISOString(), currency: price(order.price).unit_price.currency_code,
      });
      await beforeOrderResponse?.();
      return rejectCreation ? HttpResponse.error() : HttpResponse.json({ data: paddleOrder(order) });
    }),
    http.get(`${api}/transactions/:transactionId`, ({ params, request }) => {
      const order = orders.get(String(params.transactionId));
      if (!order) return new HttpResponse(null, { status: 404 });
      const include = new URL(request.url).searchParams.get("include");
      if (order.status === "completed" && !(prepaidPrice(order.price) && include === "address")) {
        expect(include).toBe(regionalPrice(order.price) ? "discount,adjustments,address" : "discount,adjustments");
        if (denyExpandedRead && include === "discount,adjustments,address") return new HttpResponse(null, { status: 403 });
      } else if (regionalPrice(order.price)) expect(include).toBe("address");
      return HttpResponse.json({ data: paddleOrder(order) });
    }),
    http.get(`${api}/transactions/:transactionId/invoice`, ({ params }) => {
      if (orders.get(String(params.transactionId))?.status !== "completed") return new HttpResponse(null, { status: 404 });
      return HttpResponse.json({ data: { url: "https://paddle-production-invoice-service-pdfs.s3.amazonaws.com/invoices/fixture.pdf" } });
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
        management_urls: { cancel: `https://customer-portal.paddle.com/example?action=cancel_subscription&token=synthetic`,
          view_subscription: `https://buyer-portal.paddle.com/subscriptions/${params.subscriptionId}/view-subscription?token=synthetic` },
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
    { method: "POST", headers, body: selectionBody(plan) }, overrides, requestOrigin);
  const usage = (overrides?: Partial<Env>) => call(`/api/choirs/${choirId}/usage?billing=${plusBillingVersion}`, { headers }, overrides).then(r => r.json());
  return { owner, choirId, headers, billing, checkout, usage };
}

async function addMember(f: Awaited<ReturnType<typeof fixture>>, user: Awaited<ReturnType<typeof identity>>) {
  const membershipId = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO memberships (id, choir_id, user_id, display_name, status) VALUES (?, ?, ?, '成员', 'active')")
    .bind(membershipId, f.choirId, user.id).run();
  return { membershipId, headers: { ...f.headers, cookie: user.cookie, "x-same-page-owner-user-id": user.id } };
}

const accountBilling = "/api/billing/live-subscriptions";
const portalUrl = (subscription: string) => `https://buyer-portal.paddle.com/subscriptions/${subscription}/view-subscription`;

async function notify(type: string, data: object, secret = liveSecret, occurredAt = new Date().toISOString(), overrides?: Partial<Env>) {
  const ts = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({ event_type: type, occurred_at: occurredAt, data });
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${ts}:${body}`));
  const hex = Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, "0")).join("");
  return call("/api/billing/paddle/live-webhook", { method: "POST", body, headers: { "Paddle-Signature": `ts=${ts};h1=${hex}` } }, overrides);
}

function complete(order: Order, secret = liveSecret) {
  order.status = "completed";
  return notify("transaction.completed", { id: order.id, subscription_id: prepaidPrice(order.price) ? null : order.sub }, secret);
}

const oneTimeCatalog = { PADDLE_LIVE_OFFERS: { version: "go-only", go: goOffer } };
const day = 86_400_000;

it("holds the same Go purchase through authorization, verifies capture once, extends it and refunds only its order", async () => {
  oneTime = true;
  const f = await fixture();
  const member = await identity();
  const { headers } = await addMember(f, member);
  const checkout = (payer = headers) => call(`${f.billing}/live-checkout`, {
    method: "POST", headers: payer, body: selectionBody("go"),
  }, oneTimeCatalog);
  const read = (payer = f.headers) => call(`/api/choirs/${f.choirId}/usage`, { headers: payer }, oneTimeCatalog).then(r => r.json());
  const reminder = (payer = f.headers) => call(`${f.billing}/expiry-reminder`, { method: "POST", headers: payer }, oneTimeCatalog);
  expect(await read()).toMatchObject({ plan: "free", billing: { offers: [{ plan: "go", oneTime: true }] } });
  expect((await checkout()).status).toBe(201);
  const order = orders.get(id("txn", 1))!;
  Object.assign(order, { status: "ready", authorized: true, country: "CN", currency: "CNY", subtotal: 9900, tax: 100 });
  expect((await notify("transaction.updated", { id: order.id })).status).toBe(200);
  expect(await read(headers)).toMatchObject({ plan: "free", billing: { status: "confirming" } });
  expect(await read()).toMatchObject({ billing: { status: "processing", offers: [] } });
  expect(await (await checkout()).json()).toMatchObject({ transactionId: order.id });
  expect((await call(`${f.billing}/live-checkout/cancel`, { method: "POST", headers }, oneTimeCatalog)).status).toBe(409);
  expect((await checkout(f.headers)).status).toBe(409);
  expect(providerPosts).toBe(1);
  order.status = "paid";
  expect(await (await checkout()).json()).toEqual({ confirming: true });
  order.status = "completed";
  expect((await notify("transaction.completed", { id: order.id })).status).toBe(502);
  order.authorized = false;
  order.subtotal = 1900;
  expect((await notify("transaction.completed", { id: order.id })).status).toBe(502);
  order.subtotal = 9900;
  const completed = new Date();
  const signal = () => notify("transaction.completed", { id: order.id, subscription_id: null }, liveSecret, completed.toISOString());
  expect((await Promise.all([signal(), signal()])).map(response => response.status)).toEqual([200, 200]);
  const firstExpiry = new Date(completed).setUTCFullYear(completed.getUTCFullYear() + 1);
  expect(await read()).toMatchObject({ plan: "configured", memberLimit: 25, billing: { expiresAt: firstExpiry } });
  expect((await reminder()).status).toBe(204);
  const expiresSoon = Date.now() + 55 * day;
  await env.DB.prepare("UPDATE paddle_live_payments SET ends_at = ? WHERE transaction_id = ?").bind(expiresSoon, order.id).run();
  expect((await reminder(headers)).status).toBe(204);
  expect((await Promise.all([reminder(), reminder()])).map(response => response.status).sort()).toEqual([200, 204]);
  expect((await checkout(f.headers)).status).toBe(201);
  const extension = orders.get(id("txn", 2))!;
  Object.assign(extension, { status: "completed", country: "US", currency: "USD", tax: 90 });
  expect((await notify("adjustment.updated", { id: id("adj", 1), transaction_id: extension.id })).status).toBe(502);
  expect((await notify("transaction.completed", { id: extension.id })).status).toBe(200);
  const extensionEnds = new Date(expiresSoon).setUTCFullYear(new Date(expiresSoon).getUTCFullYear() + 1);
  expect(await read()).toMatchObject({ billing: { expiresAt: extensionEnds } });
  expect((await reminder()).status).toBe(204);
  const payerBill = await (await call(accountBilling, { headers }, oneTimeCatalog)).json<{ subscriptions: { id: string; action: string }[] }>();
  expect(payerBill.subscriptions).toEqual([expect.objectContaining({ action: "invoice" })]);
  expect((await call(`${accountBilling}/${payerBill.subscriptions[0].id}/invoice`, { method: "POST", headers: f.headers }, oneTimeCatalog)).status).toBe(404);
  extension.refund = 1990;
  expect((await notify("adjustment.updated", { id: id("adj", 2), transaction_id: extension.id })).status).toBe(200);
  expect(await read()).toMatchObject({ plan: "configured", billing: { expiresAt: expiresSoon } });
  expect((await reminder()).status).toBe(204);
  await env.DB.prepare("UPDATE paddle_live_payments SET ends_at = ? WHERE transaction_id = ?").bind(Date.now() + 6 * day, order.id).run();
  expect((await reminder()).status).toBe(200);
  expect((await reminder()).status).toBe(204);
  order.refund = 10000;
  expect((await notify("adjustment.updated", { id: id("adj", 3), transaction_id: order.id })).status).toBe(200);
  expect(await read()).toMatchObject({ plan: "free", memberLimit: 5, scoreLimit: 10 });
  expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM paddle_live_payments").first("count")).toBe(2);
});

it("starts a new Go term at actual completion after the previous year expires", async () => {
  oneTime = true;
  const f = await fixture();
  const finish = async (index: number) => {
    expect((await f.checkout("go", oneTimeCatalog)).status).toBe(201);
    const order = orders.get(id("txn", index))!;
    Object.assign(order, { status: "completed", country: "US", currency: "USD" });
    const at = new Date().toISOString();
    expect((await notify("transaction.completed", { id: order.id }, liveSecret, at)).status).toBe(200);
    return Date.parse(at);
  };
  await finish(1);
  await env.DB.prepare("UPDATE paddle_live_payments SET starts_at = ?, ends_at = ? WHERE transaction_id = ?")
    .bind(Date.now() - 366 * day, Date.now() - day, id("txn", 1)).run();
  expect(await f.usage(oneTimeCatalog)).toMatchObject({ plan: "free", memberLimit: 5 });
  const completion = await finish(2);
  expect(await env.DB.prepare("SELECT starts_at FROM paddle_live_payments WHERE transaction_id = ?").bind(id("txn", 2)).first("starts_at")).toBe(completion);
});

it("offers Go and Plus to eligible Free members and rejects guests, outsiders, previews and Pro member purchases", async () => {
  const f = await fixture();
  const other = await fixture();
  expect(await f.usage()).toMatchObject({ billing: { status: "available", offers: [{ plan: "go" }, { plan: "plus" }] } });
  expect(await f.usage({ PADDLE_LIVE_API_KEY: undefined })).not.toHaveProperty("billing");
  expect(await f.usage({ PADDLE_LIVE_OFFERS: "bad" })).not.toHaveProperty("billing");
  expect(await f.usage({ PADDLE_LIVE_OFFERS: { ...liveOffers, plus: { ...plusOffer, priceId: go } } })).not.toHaveProperty("billing");
  expect((await f.checkout("go", { PADDLE_LIVE_CLIENT_TOKEN: "test_synthetic" })).status).toBe(404);
  expect((await f.checkout("go", {}, "https://samepage-alt.clyapps.com")).status).toBe(404);
  const buy = (headers: HeadersInit, plan = "plus") => call(`${f.billing}/live-checkout`, { method: "POST", headers, body: selectionBody(plan) });
  expect((await buy(other.headers)).status).toBe(403);
  const guest = await createGuestSessionToken({ choirId: f.choirId, guestSessionVersion: 1, expiresAt: Date.now() + 60_000 }, env.INVITE_SECRET);
  expect((await buy({ ...f.headers, cookie: `same_page_guest=${guest}` })).status).toBe(403);
  const member = await addMember(f, other.owner);
  const usagePath = `/api/choirs/${f.choirId}/usage`;
  expect(await (await call(usagePath, { headers: f.headers })).json())
    .toMatchObject({ billing: { offers: [{ plan: "go" }] } });
  expect(await (await call(`${usagePath}?billing=${plusBillingVersion}`, { headers: member.headers })).json())
    .toMatchObject({ billing: { status: "available", offers: [{ plan: "go" }, { plan: "plus" }] } });
  const unaccepted = await call(`${f.billing}/live-checkout`, { method: "POST", headers: member.headers, body: '{"plan":"plus"}' });
  expect(await unaccepted.json()).toEqual({ error: "purchase_terms_required" });
  expect((await buy(member.headers, "pro")).status).toBe(403);
  const preview = await provisionChoir({ binding: env.DB, ownerUserId: f.owner.id, ownerDisplayName: "测试",
    inviteSecret: env.INVITE_SECRET, isPreviewEntry: true, guestAdmissionMode: "open" });
  expect(await (await call(`/api/choirs/${preview.choirId}/usage`, { headers: f.headers })).json()).not.toHaveProperty("billing");
  expect((await call(`/api/choirs/${preview.choirId}/billing/live-checkout`, {
    method: "POST", headers: f.headers, body: selectionBody("plus"),
  })).status).toBe(409);
  expect(providerPosts).toBe(0);
  expect((await f.checkout("pro")).status).toBe(404);
  expect((await f.checkout("go")).status).toBe(201);
  expect((await other.checkout("plus")).status).toBe(201);
  expect(providerPosts).toBe(2);
  expect(orders.get(id("txn", 2))?.price).toBe(plus);
});

it.each(["go", "plus"])("keeps an in-flight %s member checkout private when two people try to pay and the payer is removed", async plan => {
  const f = await fixture();
  const payer = await addMember(f, await identity());
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  beforeOrderResponse = () => { enter(); return released; };
  const checkout = `${f.billing}/live-checkout`;
  const first = call(checkout, { method: "POST", headers: payer.headers, body: selectionBody(plan) });
  try {
    await Promise.race([entered, first.then(response => { throw Error(`Checkout returned ${response.status} before Paddle`); })]);
    expect((await f.checkout(plan === "go" ? "plus" : "go")).status).toBe(409);
    expect(await f.usage()).toMatchObject({ billing: { status: "processing", canManage: false, offers: [] } });
    expect((await call(`/api/choirs/${f.choirId}/memberships/${payer.membershipId}`, {
      method: "POST", headers: f.headers, body: '{"action":"remove","expectedRevision":0}',
    })).status).toBe(204);
  } finally { release(); }
  expect(await (await first).json()).toEqual({ error: "forbidden" });
  expect(providerPosts).toBe(1);
  expect((await call(`${checkout}/cancel`, { method: "POST", headers: f.headers })).status).toBe(404);
  const list = await (await call(accountBilling, { headers: payer.headers })).json<{ subscriptions: [{ id: string }] }>();
  expect(list.subscriptions).toMatchObject([{ plan, action: "cancel", driveName: null }]);
  expect((await call(`${accountBilling}/${list.subscriptions[0].id}/cancel`, { method: "POST", headers: f.headers })).status).toBe(404);
  expect((await call(`${accountBilling}/${list.subscriptions[0].id}/cancel`, { method: "POST", headers: payer.headers })).status).toBe(204);
  expect(await f.usage()).toMatchObject({ billing: { status: "available" } });
  expect(orders.get(id("txn", 1))?.status).toBe("canceled");
});

it.each([
  { plan: "go", members: 25, terms: goOneTimeTermsVersion },
  { plan: "plus", members: 100, terms: plusOneTimeTermsVersion },
])("grants $plan after ownership transfer and removal and keeps billing with the payer", async ({ plan, members, terms }) => {
  const f = await fixture();
  const payer = await addMember(f, await identity());
  const newOwner = await addMember(f, await identity());
  const checkout = { method: "POST", headers: payer.headers, body: selectionBody(plan) };
  const provider = await call(`${f.billing}/live-checkout`, checkout);
  expect(provider.status).toBe(201);
  const order = orders.get(id("txn", 1))!;
  expect(await provider.json()).toMatchObject({ transactionId: order.id });
  expect(await env.DB.prepare("SELECT purchase_terms_version FROM paddle_live_subscriptions WHERE id = ?").bind(order.intent).first())
    .toEqual({ purchase_terms_version: terms });
  expect((await call(`${f.billing}/live-checkout`, checkout)).status).toBe(200);
  expect((await f.checkout(plan)).status).toBe(409);
  const usagePath = `/api/choirs/${f.choirId}/usage?billing=${plusBillingVersion}`;
  const otherUsage = await call(usagePath, { headers: newOwner.headers }).then(response => response.json<{ billing: unknown }>());
  expect(otherUsage.billing).toEqual({ status: "processing", canManage: false, offers: [] });
  expect(await (await call(accountBilling, { headers: newOwner.headers })).json()).toEqual({ subscriptions: [] });
  expect((await call(`/api/choirs/${f.choirId}/ownership`, { method: "POST", headers: payer.headers,
    body: JSON.stringify({ membershipId: newOwner.membershipId, confirm: true }) })).status).toBe(403);
  expect((await call(`/api/choirs/${f.choirId}/ownership`, { method: "POST", headers: f.headers,
    body: JSON.stringify({ membershipId: newOwner.membershipId, confirm: true }) })).status).toBe(204);
  expect((await call(`/api/choirs/${f.choirId}/memberships/${payer.membershipId}`, {
    method: "POST", headers: payer.headers, body: '{"action":"remove","expectedRevision":0}',
  })).status).toBe(204);
  expect((await call(`/api/choirs/${f.choirId}/usage`, { headers: payer.headers })).status).toBe(403);
  const purge = await call(`/api/choirs/${f.choirId}/purge`, { method: "POST", headers: newOwner.headers,
    body: '{"confirm":true,"name":"订阅测试云盘"}' });
  expect(await purge.json()).toEqual({ error: "drive_billing_in_progress" });
  order.country = "US";
  expect((await complete(order)).status).toBe(200);
  expect((await complete(order)).status).toBe(200);
  expect(await f.usage()).toMatchObject({ plan: "configured", memberLimit: members,
    billing: { plan, status: "active", canManage: false } });
  expect((await call(`${f.billing}/live-portal`, { method: "POST", headers: newOwner.headers })).status).toBe(404);
  expect(await (await call(accountBilling, { headers: newOwner.headers })).json()).toEqual({ subscriptions: [] });
  const list = await (await call(accountBilling, { headers: payer.headers })).json<{ subscriptions: [{ id: string }] }>();
  expect(list.subscriptions).toEqual([{ id: order.intent, plan, action: "invoice", createdAt: expect.any(Number), driveName: null }]);
  const invoice = `${accountBilling}/${list.subscriptions[0].id}/invoice`;
  expect((await call(invoice, { method: "POST", headers: newOwner.headers })).status).toBe(404);
  expect((await call(invoice, { method: "POST", headers: { ...newOwner.headers, "x-same-page-owner-user-id": payer.headers["x-same-page-owner-user-id"] } })).status).toBe(403);
  expect(await (await call(invoice, { method: "POST", headers: payer.headers }, { PADDLE_LIVE_OFFERS: undefined })).json())
    .toEqual({ url: "https://paddle-production-invoice-service-pdfs.s3.amazonaws.com/invoices/fixture.pdf" });
  expect((await notify("transaction.completed", {
    id: id("txn", 2), subscription_id: order.sub, origin: "subscription_payment_method_change",
  })).status).toBe(200);
  const ledger = await env.DB.prepare("SELECT transaction_id FROM paddle_live_payments").all();
  expect(ledger.results).toEqual([{ transaction_id: order.id }]);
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

it("respects a Paddle rejection across payers before allowing a fresh Go checkout", async () => {
  const f = await fixture();
  const { headers } = await addMember(f, await identity());
  network.use(http.post(`${api}/transactions`, () =>
    HttpResponse.json({ error: { type: "api_error", code: "too_many_requests" } },
      { status: 429, headers: { "Retry-After": "45" } }), { once: true }));
  const first = await f.checkout("go");
  expect(first.status).toBe(429);
  expect(first.headers.get("Retry-After")).toBe("45");
  expect(await first.json()).toEqual({ error: "checkout_rate_limited", retryAfterSeconds: 45 });
  expect(await f.usage()).toMatchObject({ billing: { status: "available" } });
  const retry = await call(`${f.billing}/live-checkout`, { method: "POST", headers, body: selectionBody("go") });
  expect(retry.status).toBe(429);
  expect(Number(retry.headers.get("Retry-After"))).toBeGreaterThan(0);
  expect(previewCountries).toHaveLength(2);
  expect(providerPosts).toBe(0);
  await env.DB.prepare("UPDATE rate_limits SET window_expires_at = 0 WHERE key = ?").bind(`paddle-live-create:${f.choirId}`).run();
  expect((await f.checkout("go")).status).toBe(201);
  expect(providerPosts).toBe(1);
});

it("recovers a lost Go response only for its payer from a signed event and matching Paddle read", async () => {
  const f = await fixture();
  const { headers } = await addMember(f, await identity());
  const buy = () => call(`${f.billing}/live-checkout`, { method: "POST", headers, body: selectionBody("go") });
  const usage = () => call(`/api/choirs/${f.choirId}/usage`, { headers }).then(r => r.json());
  rejectCreation = true;
  expect((await buy()).status).toBe(502);
  const order = orders.get(id("txn", 1))!;
  const event = paddleOrder(order);
  await env.DB.prepare("UPDATE paddle_live_subscriptions SET created_at = 1 WHERE id = ?").bind(order.intent).run();
  expect((await buy()).status).toBe(409);
  expect((await notify("transaction.created", event, sandboxSecret)).status).toBe(403);
  order.intent = crypto.randomUUID();
  expect((await notify("transaction.created", event)).status).toBe(502);
  expect(await usage()).toMatchObject({ billing: { status: "processing", checkoutPending: true, offers: [] } });
  const other = await f.usage();
  expect(other).toMatchObject({ billing: { status: "processing", offers: [] } });
  expect(other).not.toHaveProperty("billing.checkoutPending");
  order.intent = event.custom_data.samepage_live_checkout;
  expect((await notify("transaction.created", event)).status).toBe(200);
  expect(await usage()).toMatchObject({ plan: "free", billing: { status: "ready", offers: [{ plan: "go" }] } });
  expect((await f.checkout("go")).status).toBe(409);
  expect(await (await buy()).json()).toMatchObject({ transactionId: order.id });
  expect(providerPosts).toBe(1);
});

it.each([{ status: 422, retry: 201 }, { status: 429, retry: 409 }, { status: 503, retry: 409 }])(
  "handles a subsequent checkout after Paddle returns $status", async ({ status, retry }) => {
    const f = await fixture();
    network.use(http.post(`${api}/transactions`, () => new HttpResponse(null, { status }), { once: true }));

    const first = await f.checkout();
    expect(first.status).toBe(502);
    expect(await first.json()).toEqual({ error: "checkout_unconfirmed" });
    expect((await f.checkout()).status).toBe(retry);
    expect(providerPosts).toBe(retry === 201 ? 1 : 0);
  },
);

it.each([0, 2500, 7900])("applies the same validated Plus checkout to a discount of %i minor units", async discount => {
  const f = await fixture();
  const other = await fixture();
  expect((await f.checkout()).status).toBe(201);
  const order = orders.get(id("txn", 1))!;
  Object.assign(order, { country: "US", discount });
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
  expect(await f.usage()).toMatchObject({ plan: "configured", limitBytes: 25 * 1024 ** 3, memberLimit: 100, scoreLimit: null,
    billing: { plan: "plus", status: "active" } });
  expect(await other.usage()).toMatchObject({ plan: "free", memberLimit: 5 });
  const ledger = await env.DB.prepare("SELECT total FROM paddle_live_payments").all();
  expect(ledger.results).toEqual([{ total: String(7900 - discount) }]);
});

it.each([
  ["CN", "CNY", 39900, 2394, "wechat_pay"],
  ["US", "USD", 7900, 474, "card"],
  ["HK", "USD", 7900, 0, "card"],
] as const)("settles Plus for %s after authoritative read-back of captured payment", async (country, currency, subtotal, tax, method) => {
  const f = await fixture();
  const checkoutUrl = `${f.billing}/live-checkout`;
  const unaccepted = await call(checkoutUrl, { method: "POST", headers: f.headers, body: '{"plan":"plus"}' });
  expect(await unaccepted.json()).toEqual({ error: "purchase_terms_required" });
  expect((await f.checkout("plus")).status).toBe(201);
  expect(previewCountries.sort()).toEqual(["CN", "US"]);
  const order = orders.get(id("txn", 1))!;
  Object.assign(order, { country, currency, subtotal, tax, method, status: "ready", authorized: true });
  expect((await notify("transaction.ready", { id: order.id })).status).toBe(200);
  expect((await complete(order)).status).toBe(502);
  order.authorized = false;
  denyExpandedRead = true;
  expect((await complete(order)).status).toBe(502);
  expect(await f.usage()).toMatchObject({ plan: "free", memberLimit: 5 });
  expect(await env.DB.prepare("SELECT count(*) AS count FROM paddle_live_payments").first("count")).toBe(0);
  denyExpandedRead = false;
  expect((await complete(order)).status).toBe(200);
  expect((await complete(order)).status).toBe(200);
  expect(await f.usage()).toMatchObject({ plan: "configured", limitBytes: 25 * 1024 ** 3, memberLimit: 100,
    billing: { status: "active", plan: "plus", expiresAt: expect.any(Number) } });
  expect(await env.DB.prepare("SELECT total FROM paddle_live_payments").all())
    .toMatchObject({ results: [{ total: String(subtotal + tax) }] });
  expect(await env.DB.prepare("SELECT purchase_mode, purchase_terms_version, subscription_id FROM paddle_live_subscriptions").first())
    .toEqual({ purchase_mode: "one_time", purchase_terms_version: plusOneTimeTermsVersion, subscription_id: null });
});

it("queues Plus behind a paid Go term without reducing Go time or allowing another overlapping purchase", async () => {
  const f = await fixture();
  expect((await f.checkout("go")).status).toBe(201);
  const goOrder = orders.get(id("txn", 1))!;
  goOrder.country = "US";
  expect((await complete(goOrder)).status).toBe(200);
  const transition = Date.now() + day;
  await env.DB.prepare("UPDATE paddle_live_payments SET ends_at = ? WHERE transaction_id = ?").bind(transition, goOrder.id).run();
  expect(await f.usage()).toMatchObject({ billing: { plan: "go", offers: [{ plan: "go" }, { plan: "plus", startsAt: transition }] } });
  const member = await addMember(f, await identity());
  const memberUsage = () => call(`/api/choirs/${f.choirId}/usage?billing=${plusBillingVersion}`, { headers: member.headers }).then(response => response.json());
  const buyAsMember = () => call(`${f.billing}/live-checkout`, { method: "POST", headers: member.headers, body: selectionBody("plus") });
  expect(await memberUsage()).toMatchObject({ billing: { plan: "go", offers: [{ plan: "go" }] } });
  expect((await buyAsMember()).status).toBe(409);
  expect(providerPosts).toBe(1);
  expect((await f.checkout("plus")).status).toBe(201);
  const plusOrder = orders.get(id("txn", 2))!;
  plusOrder.country = "US";
  expect((await complete(plusOrder)).status).toBe(200);
  expect(await f.usage()).toMatchObject({ plan: "configured", memberLimit: 25,
    billing: { plan: "go", expiresAt: transition, scheduledPlusAt: transition, offers: [] } });
  expect(await env.DB.prepare("SELECT starts_at FROM paddle_live_payments WHERE transaction_id = ?").bind(plusOrder.id).first("starts_at"))
    .toBe(transition);
  expect((await f.checkout("go")).status).toBe(409);
  expect((await f.checkout("plus")).status).toBe(409);
  expect(providerPosts).toBe(2);
  const purge = await call(`/api/choirs/${f.choirId}/purge`, { method: "POST", headers: f.headers,
    body: '{"confirm":true,"name":"订阅测试云盘"}' });
  expect(await purge.json()).toEqual({ error: "drive_billing_in_progress" });

  const elapsed = Date.now() - 1000;
  await env.DB.batch([
    env.DB.prepare("UPDATE paddle_live_payments SET starts_at = ?, ends_at = ? WHERE transaction_id = ?")
      .bind(elapsed - day, elapsed, goOrder.id),
    env.DB.prepare("UPDATE paddle_live_payments SET starts_at = ? WHERE transaction_id = ?").bind(elapsed, plusOrder.id),
  ]);
  expect(await f.usage()).toMatchObject({ plan: "configured", memberLimit: 100,
    billing: { plan: "plus", offers: [{ plan: "plus", oneTime: true }] } });
  expect(await memberUsage()).toMatchObject({ billing: { plan: "plus", offers: [] } });
  expect((await buyAsMember()).status).toBe(409);
  expect(providerPosts).toBe(2);
  plusOrder.refund = 7900;
  expect((await notify("adjustment.updated", { id: id("adj", 1), transaction_id: plusOrder.id })).status).toBe(200);
  expect(await f.usage()).toMatchObject({ plan: "free", memberLimit: 5, billing: { status: "available" } });
});

it("resumes legacy Plus checkout and preserves its original terms, renewals and refunds", async () => {
  const f = await fixture();
  const order: Order = { id: id("txn", 1), sub: id("sub", 1), price: legacyPlus, intent: crypto.randomUUID(),
    status: "draft", origin: "api", discount: 0, captured: null, discountMatches: true, refund: 0 };
  orders.set(order.id, order);
  subscriptions.set(order.sub, { state: "active", cancelAtEnd: false, price: legacyPlus, updated: period.starts_at, currency: "CNY" });
  await env.DB.prepare(`INSERT INTO paddle_live_subscriptions
    (id, drive_id, owner_membership_id, owner_user_id, plan_key, price_id, currency_code, unit_amount, tax_mode,
    storage_bytes, member_limit, phase, created_at, checkout_transaction_id)
    SELECT ?, id, owner_membership_id, ?, 'plus', ?, 'CNY', '19900', 'internal', ?, 50, 'ready', ?, ? FROM choirs WHERE id = ?`)
    .bind(order.intent, f.owner.id, legacyPlus, 20 * 1024 ** 3, Date.now(), order.id, f.choirId).run();
  expect(await f.usage()).toMatchObject({ billing: { offers: [{ plan: "plus", limits: { storageGb: 20, members: 50 } }] } });
  expect((await f.checkout()).status).toBe(200);
  expect((await complete(order)).status).toBe(200);
  const sub = subscriptions.get(order.sub)!;
  sub.cancelAtEnd = true;
  expect((await notify("subscription.updated", { id: order.sub })).status).toBe(200);
  expect(await f.usage()).toMatchObject({ billing: { status: "canceling", canManage: true, plan: "plus" } });
  const portal = await call(`${f.billing}/live-portal`, { method: "POST", headers: f.headers });
  expect(await portal.json()).toEqual({ url: portalUrl(order.sub) });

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
  expect(await f.usage()).toMatchObject({ plan: "configured", limitBytes: 20 * 1024 ** 3, memberLimit: 50 });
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
    { plan: "plus", currency: "USD", amount: "7900", taxMode: "external", oneTime: true, pricingModel: "plus-country-v1" },
  ] } });
  expect(await f.usage(oneTimeCatalog)).toMatchObject({ billing: { offers: [{ plan: "go" }] } });
  expect((await f.checkout("plus", oneTimeCatalog)).status).toBe(404);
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

it("shares configured prices, rejects a stale quote and settles a draft on its original offer after the catalog changes", async () => {
  const f = await fixture();
  const pricing = { base: repricedPlusPricing.base, china: repricedPlusPricing.china };
  const current = { PADDLE_LIVE_OFFERS: { ...liveOffers, plus: { ...plusOffer, priceId: repricedPlus, pricing } } };
  const reference = await call("/api/pricing/market", undefined, current);
  expect(await reference.json()).toEqual({ market: "international",
    catalog: { version: liveOffers.version, go: goOffer.pricing, plus: pricing } });
  expect(await f.usage(current)).toMatchObject({ billing: { offers: [{ plan: "go" }] } });
  const usage = async (overrides: Partial<Env>) => (await call(`/api/choirs/${f.choirId}/usage?billing=${catalogBillingVersion}`,
    { headers: f.headers }, overrides)).json<{ billing: { offers: { plan: string; offerVersion?: string }[] } }>();
  const checkout = (offerVersion: string | undefined, overrides: Partial<Env>) => call(`${f.billing}/live-checkout`, {
    method: "POST", headers: f.headers, body: JSON.stringify({ plan: "plus", acceptTerms: plusOneTimeTermsVersion, offerVersion }),
  }, overrides);
  const older = (await usage(settings)).billing.offers.find(offer => offer.plan === "plus")!;
  const quote = (await usage(current)).billing.offers.find(offer => offer.plan === "plus")!;
  expect(quote).toMatchObject({ amount: "8900", pricing, offerVersion: expect.any(String) });
  expect(quote.offerVersion).not.toBe(older.offerVersion);
  expect((await checkout(older.offerVersion, current)).status).toBe(409);
  expect((await checkout(undefined, current)).status).toBe(409);
  expect(providerPosts).toBe(0);
  expect((await checkout(quote.offerVersion, current)).status).toBe(201);

  const order = orders.get(id("txn", 1))!;
  expect(order.price).toBe(repricedPlus);
  expect((await usage(oneTimeCatalog)).billing.offers).toMatchObject([{ plan: "plus", pricing, offerVersion: quote.offerVersion }]);
  expect((await checkout(quote.offerVersion, oneTimeCatalog)).status).toBe(200);
  Object.assign(order, { status: "completed", country: "CN", currency: "CNY", subtotal: 44900 });
  expect((await notify("transaction.completed", { id: order.id }, liveSecret, new Date().toISOString(), oneTimeCatalog)).status).toBe(200);
  expect(await f.usage(oneTimeCatalog)).toMatchObject({ limitBytes: 25 * 1024 ** 3, memberLimit: 100,
    billing: { plan: "plus", status: "active" } });
});

it.each([
  ["CN", "CNY", 9900, 594], ["US", "USD", 1900, 169], ["HK", "USD", 1900, 0],
] as const)("settles Go at Paddle's exact %s subtotal and tax, without a client country or currency", async (country, currency, subtotal, tax) => {
  const f = await fixture();
  const placeOrder = (body: object) => call(`${f.billing}/live-checkout`, {
    method: "POST", headers: { ...f.headers, "cf-ipcountry": country === "CN" ? "US" : "CN" }, body: JSON.stringify(body),
  });
  expect((await placeOrder({ plan: "go", acceptTerms: goOneTimeTermsVersion, country: "CN", currency: "CNY" })).status).toBe(400);
  expect((await placeOrder({ plan: "go", acceptTerms: goOneTimeTermsVersion })).status).toBe(201);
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

it("keeps a historical Go checkout and renewal valid after retiring recurring Go sales", async () => {
  oneTime = false;
  const f = await fixture();
  const other = await fixture();
  expect((await f.checkout("go", { PADDLE_LIVE_OFFERS: { version: "invalid", go: { priceId: go } } })).status).toBe(404);
  const order: Order = { id: id("txn", 1), sub: id("sub", 1), price: go, intent: crypto.randomUUID(), status: "draft", origin: "api",
    discount: 0, captured: null, discountMatches: true, refund: 0 };
  orders.set(order.id, order);
  const sub = { state: "active", cancelAtEnd: false, price: go, updated: new Date().toISOString(), currency: "USD" };
  subscriptions.set(order.sub, sub);
  await env.DB.prepare(`INSERT INTO paddle_live_subscriptions
    (id, drive_id, owner_membership_id, owner_user_id, plan_key, price_id, currency_code, unit_amount, tax_mode,
    pricing_model, storage_bytes, member_limit, phase, created_at, checkout_transaction_id, purchase_terms_version)
    SELECT ?, id, owner_membership_id, ?, 'go', ?, 'USD', '1900', 'external', 'go-country-v1', ?, 25, 'ready', ?, ?, ? FROM choirs WHERE id = ?`)
    .bind(order.intent, f.owner.id, go, 5 * 1024 ** 3, Date.now(), order.id, goPurchaseTermsVersion, f.choirId).run();
  expect((await f.checkout("go")).status).toBe(200);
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
  ["go", "backup", "https://samepage-alt.clyapps.com"],
  ["go", "backup2", "https://samepage-vps.clyapps.com"],
  ["plus", "backup2", "https://samepage-vps.clyapps.com"],
])("shows offers and creates one %s checkout through %s", async (plan, route, entry) => {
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
  expect(await quote.json()).toEqual({ market: "china", catalog: {
    version: liveOffers.version, go: goOffer.pricing, plus: plusOffer.pricing,
  } });
  const usage = await call(`/api/_entry/${route}/choirs/${f.choirId}/usage?billing=${plusBillingVersion}`, { headers }, connection);
  expect(await usage.json()).toMatchObject({ billing: { status: "available", offers: expect.arrayContaining([expect.objectContaining({ plan })]) } });
  const checkoutPath = `/api/_entry/${route}/choirs/${f.choirId}/billing/live-checkout`;
  const init = { method: "POST", headers, body: selectionBody(plan) };
  expect((await call(checkoutPath, { ...init, headers: { ...headers, origin: entry } }, connection)).status).toBe(404);
  expect(providerPosts).toBe(0);
  const checkout = await call(checkoutPath, init, connection);
  expect(checkout.status).toBe(201);
  expect(providerPosts).toBe(1);
  expect(previewCountries.sort()).toEqual(["CN", "US"]);
  const recovered = await f.checkout(plan);
  expect(recovered.status).toBe(200);
  expect(await recovered.json()).toEqual(await checkout.json());
  expect(providerPosts).toBe(1);
});
