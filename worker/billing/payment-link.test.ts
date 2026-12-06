import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { isApiPath } from "../../src/client/pwa-navigation";
import type { Env } from "../env";
import worker from "../index";

const origin = "https://samepage.clyapps.com";
const path = "/api/billing/paddle/pay";
const transaction = `txn_${"a".repeat(26)}`;
const clientToken = "live_synthetic";
const apiKey = "server-only-key";
const webhookSecret = "server-only-signature";
const call = (target: string, override: Partial<Env> = {}, from = origin) => worker.fetch(new Request(`${from}${target}`, {
  headers: { "Accept-Language": "zh-CN" },
}), {
  ...env, BETTER_AUTH_URL: origin, RELEASE_CHANNELS_ENABLED: "true",
  PADDLE_LIVE_CLIENT_TOKEN: clientToken, PADDLE_LIVE_API_KEY: apiKey, PADDLE_LIVE_WEBHOOK_SECRET: webhookSecret,
  ...override,
}, createExecutionContext());

it("serves the direct Paddle link from the Worker with just the public token and without reflecting the query", async () => {
  expect(isApiPath(path)).toBe(true);
  const response = await call(`${path}?_ptxn=${transaction}&next=${encodeURIComponent("<script>alert(1)</script>")}`, {
    PADDLE_LIVE_API_KEY: undefined, PADDLE_LIVE_WEBHOOK_SECRET: undefined, PADDLE_LIVE_CATALOG: undefined,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Language")).toBe("zh-Hans");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(response.headers.get("X-Robots-Tag")).toContain("noindex");
  const csp = response.headers.get("Content-Security-Policy");
  expect(csp).toContain("script-src 'self' https://cdn.paddle.com");
  expect(csp).toContain("frame-src https://buy.paddle.com https://cdn.paddle.com");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).not.toContain("unsafe-eval");
  const page = await response.text();
  expect(page).toContain(`src="${path}.js"`);
  expect(page).toContain(`data-token="${clientToken}"`);
  expect(page).toContain("<h1>付款</h1>");
  expect(page).not.toContain(transaction);
  expect(page).not.toContain("alert(1)");

  const configured = await (await call(`${path}?_ptxn=${transaction}`)).text();
  expect(configured).not.toContain(apiKey);
  expect(configured).not.toContain(webhookSecret);
});

it.each(["", "?_ptxn=broken", `?_ptxn=${transaction}&_ptxn=${transaction}`])(
  "shows the link instructions without loading Paddle for %s", async query => {
    const response = await call(`${path}${query}`);
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain("请打开 Paddle 发来的完整付款链接。");
    expect(page).not.toContain("<script");
    expect(page).not.toContain(clientToken);
  },
);

it.each([undefined, "test_synthetic", "live_\"><script>unsafe</script>"])(
  "keeps a missing or invalid live client token out of the payment page", async token => {
    const response = await call(`${path}?_ptxn=${transaction}`, { PADDLE_LIVE_CLIENT_TOKEN: token });
    expect(response.status).toBe(503);
    const page = await response.text();
    expect(page).toContain("付款页面暂不可用");
    expect(page).not.toContain("<script");
    if (token) expect(page).not.toContain(token);
  },
);

it("serves a separate script and limits the page to the approved host", async () => {
  const response = await call(`${path}.js`);
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toContain("text/javascript");
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  const script = await response.text();
  expect(script).toContain("https://cdn.paddle.com/paddle/v2/paddle.js");
  expect(script).not.toContain("Checkout.open(");
  expect(script).not.toContain(clientToken);
  const backup = "https://samepage-alt.clyapps.com";
  expect((await call(`${path}?_ptxn=${transaction}`, {}, backup)).status).toBe(404);
  expect((await call(path, { BETTER_AUTH_URL: backup })).status).toBe(404);
});
