import { readResponseObject } from "./storage/read-response-object";
import legacyRoot from "./legacy-root.js?raw";
import legacyLaunch from "./legacy-launch.js?raw";
import retirement from "./retire-sw.js?raw";
import { legacyAppPath } from "../src/client/pwa-navigation";
import { siteOrigin, sitePages, websiteFile } from "../src/shared/website-pages";
import { readPreviewChoir } from "./choirs/admission";
import type { Env } from "./env";

const pages = /^\/(?:faq|pricing|privacy|terms|refunds|help(?:\/mic)?)\/?$/;

const noStore = { "Cache-Control": "private, no-store" };

export function appTransition(url: URL, scoped: boolean) {
  const { pathname, search } = url;
  // A Location without a fragment inherits the original fragment in the browser.
  const redirect = (path: string) => new Response(null, { status: 307, headers: { ...noStore, Location: path + search } });
  if (pathname === "/legacy-root.js" && scoped) {
    return new Response(legacyRoot, {
      headers: { ...noStore, "Content-Type": "text/javascript", "X-Content-Type-Options": "nosniff" },
    });
  }
  if (pathname === "/legacy-launch.js") {
    return new Response(legacyLaunch, {
      headers: { ...noStore, "Content-Type": "text/javascript", "Service-Worker-Allowed": "/app", "X-Content-Type-Options": "nosniff" },
    });
  }
  if (pathname === (scoped ? "/sw.js" : "/app/sw.js") || pathname === "/legacy-root.js") {
    return new Response(`const legacyAppPath = ${legacyAppPath};\n${retirement}`, {
      headers: { ...noStore, "Content-Type": "text/javascript", "X-Content-Type-Options": "nosniff", "X-Same-Page-Retire": "1" },
    });
  }
  if (!scoped) {
    // Stable may still be an old release while Beta migrates, or after rollback.
    if (pathname === "/app/") return redirect(url.searchParams.has("join") ? "/" : "/app");
    if (pathname.startsWith("/app/") && legacyAppPath.test(pathname.slice(4))) return redirect(pathname.slice(4));
    return;
  }
  if (pathname === "/app" || (pathname === "/" && url.searchParams.has("join"))) return redirect("/app/");
  if (legacyAppPath.test(pathname)) return redirect("/app" + pathname);
}

const sitemap = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
  [...sitePages.map(page => page.path), "/help", "/faq"]
    .map(path => `<url><loc>${siteOrigin}${path}</loc></url>`).join("\n") + "</urlset>";

export async function website(request: Request, env: Env) {
  const url = new URL(request.url);
  const { pathname } = url;
  const read = ["GET", "HEAD"].includes(request.method);
  if (read && pathname === "/sample") {
    const choir = await readPreviewChoir(env.DB);
    return new Response(null, { status: 302, headers: {
      ...noStore, "X-Robots-Tag": "noindex", Location: choir ? "/app/choirs/" + encodeURIComponent(choir.id) + "?experience=1" : "/app/",
    } });
  }
  if (read && (pathname === "/robots.txt" || pathname === "/sitemap.xml")) {
    const robots = pathname === "/robots.txt";
    const body = robots ? `User-agent: *\nAllow: /\nSitemap: ${siteOrigin}/sitemap.xml\n` : sitemap;
    return new Response(request.method === "HEAD" ? null : body, { headers: {
      "Content-Type": (robots ? "text/plain" : "application/xml") + "; charset=utf-8", "Cache-Control": "no-cache",
    } });
  }
  if (pathname === "/" && url.searchParams.has("join")) return;
  if (pathname.startsWith("/app/") || pathname.startsWith("/api/") || pathname.startsWith("/_releases/")) return;
  // Static playback notices such as soundfont/LICENSE have no extension.
  if (pathname.startsWith("/playback/") || pathname.startsWith("/soundfont/")) return;
  // Vite serves extensionless development modules such as /@vite/client
  // and /@react-refresh through the asset binding.
  if (env.RELEASE_CHANNELS_ENABLED !== "true" && pathname.startsWith("/@")) return;
  // Preserve the bare root for legacy installed icons and hash invitations.
  if (read && (pathname === "/en" || pathname === "/en/")) {
    return new Response(null, { status: 308, headers: { Location: "/" + url.search } });
  }
  const localized = sitePages.find(item => item.path === pathname);
  const html = pages.test(pathname) || Boolean(localized);
  if (read && !html && !pathname.includes(".") && pathname !== "/app" && pathname !== "/api" && !legacyAppPath.test(pathname)) {
    const match = sitePages.find(item => item.path === pathname + "/" || item.path + "/" === pathname);
    if (match) return new Response(null, { status: 308, headers: { Location: match.path + url.search } });
    return new Response(null, { status: 404, headers: noStore });
  }
  if (!html && !url.pathname.startsWith("/site/")) return;
  if (!read) return new Response(null, { status: 405 });
  const file = html ? websiteFile(pathname) : url.pathname.slice("/site/".length);
  if (!html && !/^assets\/[\w.-]+$/.test(file)) return new Response(null, { status: 404 });
  const headers = new Headers({
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "SAMEORIGIN",
    "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Resource-Policy": "same-origin",
    "Strict-Transport-Security": "max-age=15552000; includeSubDomains", "Origin-Agent-Cluster": "?1",
    "Permissions-Policy": "camera=(), geolocation=(), microphone=()",
    "Cache-Control": html ? "no-cache" : "public, max-age=31536000, immutable",
  });
  if (env.RELEASE_CHANNELS_ENABLED === "true") {
    const bucket = env.FRONTEND_RELEASES;
    const prefix = "public-intro/site/";
    let key = prefix + file;
    if (html && pathname !== "/") {
      // One metadata read pins the entire response to one publication. Older
      // releases have only the SPA entry and still support the original routes.
      const entry = await bucket?.head(prefix + "index.html");
      const revision = entry?.customMetadata?.pages;
      if (revision) key = prefix + "pages/" + revision + "/" + file.slice("pages/".length);
      else if (localized) return new Response(null, { status: 503, headers: noStore });
      else key = prefix + "index.html";
    }
    const tag = request.headers.get("If-None-Match");
    const match = tag?.match(/^"([^"]+)"$/);
    const { object, body } = await readResponseObject(request, bucket, key, match ? { etagDoesNotMatch: match[1] } : undefined);
    if (!object) return new Response(null, { status: html ? 503 : 404, headers: noStore });
    // S3 preserves the HTTP type but lowercases custom metadata keys in R2.
    const type = object.httpMetadata?.contentType ?? object.customMetadata?.contentType ?? object.customMetadata?.contenttype;
    headers.set("Content-Type", html ? "text/html; charset=utf-8" : type ?? "application/octet-stream");
    headers.set("ETag", object.httpEtag);
    if (tag === object.httpEtag || (match && request.method === "GET" && !body)) return new Response(null, { status: 304, headers });
    return new Response(body, { headers });
  }
  const asset = await env.ASSETS.fetch(new URL(html ? (pathname === "/" ? "/site/" : "/site/" + file) : pathname, url.origin));
  const type = asset.headers.get("Content-Type") ?? "";
  if (html && asset.ok && type.startsWith("text/plain")) {
    headers.set("Content-Type", "text/html; charset=utf-8");
    return new Response(request.method === "HEAD" ? null : asset.body, { headers });
  }
  if (!asset.ok || html !== type.includes("text/html")) return new Response(null, { status: 404 });
  headers.set("Content-Type", type);
  if (!html) return new Response(request.method === "HEAD" ? null : asset.body, { headers });
  // Vite dev serves the source template. Reject a production SPA fallback
  // if the website build is missing from a local preview.
  const document = (await asset.text()).replace('src="/src/client/main.tsx"', 'src="/src/client/website.tsx"');
  if (!document.includes("/site/assets/") && !document.includes("/src/client/website.tsx")) {
    return new Response(null, { status: 503, headers: noStore });
  }
  return new Response(request.method === "HEAD" ? null : document, { headers });
}
