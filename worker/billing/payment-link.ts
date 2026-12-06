import { Hono } from "hono";
import { html, raw } from "hono/html";
import { localeFromAcceptLanguage, type AppLocale } from "../../src/i18n/locales";
import de from "../../src/i18n/messages/de/paddlePayment.json";
import en from "../../src/i18n/messages/en/paddlePayment.json";
import es419 from "../../src/i18n/messages/es-419/paddlePayment.json";
import fr from "../../src/i18n/messages/fr/paddlePayment.json";
import it from "../../src/i18n/messages/it/paddlePayment.json";
import ja from "../../src/i18n/messages/ja/paddlePayment.json";
import ko from "../../src/i18n/messages/ko/paddlePayment.json";
import ptBR from "../../src/i18n/messages/pt-BR/paddlePayment.json";
import zhHans from "../../src/i18n/messages/zh-Hans/paddlePayment.json";
import zhHantTW from "../../src/i18n/messages/zh-Hant-TW/paddlePayment.json";
import type { AppEnvironment } from "../env";
import { isLiveBillingOrigin, liveClientToken, transactionId } from "./paddle-live";
import script from "./payment-link-browser.js?raw";

const messages = {
  de, en, "es-419": es419, fr, it, ja, ko, "pt-BR": ptBR, "zh-Hans": zhHans, "zh-Hant-TW": zhHantTW,
} satisfies Record<AppLocale, typeof zhHans>;
const page = "/billing/paddle/pay";
const contentSecurityPolicy = [
  "default-src 'none'",
  "style-src 'unsafe-inline' https://cdn.paddle.com",
  "img-src 'self' https://cdn.paddle.com",
  "font-src https://cdn.paddle.com",
  "frame-src https://buy.paddle.com https://cdn.paddle.com",
  "connect-src https://api.paddle.com https://create-checkout.paddle.com https://buy.paddle.com https://cdn.paddle.com",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join("; ");

export const paddlePaymentLinkRoutes = new Hono<AppEnvironment>();

// Released service workers already exclude /api from the navigation shell.
paddlePaymentLinkRoutes.get(page, c => {
  if (!isLiveBillingOrigin(c.env, c.req.url)) return c.notFound();
  const locale = localeFromAcceptLanguage(c.req.header("Accept-Language"));
  const t = messages[locale];
  const transactions = new URL(c.req.url).searchParams.getAll("_ptxn");
  const hasTransaction = transactions.length === 1 && transactionId.safeParse(transactions[0]).success;
  const token = hasTransaction ? liveClientToken.safeParse(c.env.PADDLE_LIVE_CLIENT_TOKEN).data : undefined;
  const status = token ? t.opening : hasTransaction ? t.unavailable : t.missingLink;
  // Send the small bootstrap with the page so a failed second request can still show a retry action.
  const nonce = token ? crypto.randomUUID() : undefined;
  const scriptPolicy = nonce ? `script-src 'nonce-${nonce}' https://cdn.paddle.com` : "script-src 'none'";
  c.header("Cache-Control", "no-store");
  c.header("Content-Language", locale);
  c.header("Content-Security-Policy", `${contentSecurityPolicy}; ${scriptPolicy}`);
  c.header("Referrer-Policy", "no-referrer");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("X-Robots-Tag", "noindex, nofollow");

  return c.html(html`<!doctype html>
<html lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${t.title} · ${t.brand}</title>
  <style>
    :root { color-scheme: light; color: #18383d; background: #f5f8f7; font: 100%/1.5 system-ui, sans-serif; }
    * { box-sizing: border-box; }
    body { min-block-size: 100vh; min-block-size: 100svh; margin: 0; padding: 1rem; display: grid; place-items: center; }
    main { inline-size: min(100%, 28rem); padding: clamp(1.25rem, 5vw, 2rem); background: white; border: 1px solid #dbe6e4; border-radius: 1rem; }
    header { display: flex; align-items: center; gap: .625rem; font-weight: 650; }
    header img { border-radius: .5rem; }
    h1 { margin: 1.125rem 0 .375rem; font-size: 1.5rem; line-height: 1.25; }
    p { margin: 0; color: #405e61; overflow-wrap: anywhere; }
    nav { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; margin-block-start: 1.25rem; }
    a, button { padding: .625rem .75rem; color: #004b56; font: inherit; font-weight: 600; border-radius: .5rem; }
    button { color: white; background: #004b56; border: 1px solid #004b56; cursor: pointer; }
    :where(a,button):focus-visible { outline: 2px solid #00717f; outline-offset: 3px; }
  </style>
</head>
<body>
  <main>
    <header><img src="/icon-192.png" alt="" width="32" height="32"> <span>${t.brand}</span></header>
    <h1>${t.title}</h1>
    <p id="payment-status" role="status">${status}</p>
    ${token ? html`<noscript><p>${t.enableScripts}</p></noscript>` : null}
    <nav>
      ${token ? html`<button id="payment-retry" type="button" hidden>${t.retry}</button>` : null}
      <a href="/drives">${t.back}</a>
    </nav>
  </main>
  ${token ? html`<script nonce="${nonce}" data-token="${token}" data-opened="${t.opened}"
    data-failed="${t.failed}" data-closed="${t.closed}" data-completed="${t.completed}">${raw(script)}</script>` : null}
</body>
</html>`, hasTransaction && !token ? 503 : 200);
});
