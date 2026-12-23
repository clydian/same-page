import { readResponseObject } from "../storage/read-response-object";
import { appTransition } from "../website";
import { connectionOrigins } from "../connection/config";
import { releasePrefix, releaseSha256, sharedAlphaTabKey } from "../../src/shared/release-channels";
import type { Env } from "../env";
import { appShellPermissions } from "../../src/shared/app-shell-permissions";
import { manifest, preference, selectChannelRelease } from "./catalog";
const security = {
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "SAMEORIGIN",
  "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Resource-Policy": "same-origin", "Origin-Agent-Cluster": "?1",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=()", "Strict-Transport-Security": "max-age=15552000; includeSubDomains",
};
const unavailable = (status = 503) => new Response("暂时无法取得应用版本，请联网后重试。此设备保存的内容仍然保留。", { status, headers: { ...security, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" } });
export async function legacyAsset(request: Request, env: Env): Promise<Response | null> {
  const file = new URL(request.url).pathname.slice(1);
  if (!env.FRONTEND_RELEASES || !/^(?:assets|pdfjs|font|soundfont|playback|third-party)\//.test(file) || /(?:\.\.|%)/.test(file)) return null;
  const { object, body } = await readResponseObject(request, env.FRONTEND_RELEASES, 'legacy/' + file);
  if (!object || !object.customMetadata?.sha256) return null;
  return new Response(body, { headers: { ...security, 'Content-Type': object.customMetadata.contentType ?? 'application/octet-stream', 'Cache-Control': 'public, max-age=31536000, immutable' } });
}
export async function serveReleaseAsset(request: Request, env: Env): Promise<Response> {
  const response = await releaseAssetResponse(request, env);
  const origin = request.headers.get("Origin");
  if (["GET", "HEAD"].includes(request.method) && /^\/_releases\/[a-f0-9]{40}\//.test(new URL(request.url).pathname) && connectionOrigins(env)) {
    if (origin && connectionOrigins(env)?.includes(origin)) response.headers.set("Access-Control-Allow-Origin", origin);
    response.headers.append("Vary", "Origin");
  }
  return response;
}
async function releaseAssetResponse(request: Request, env: Env): Promise<Response> {
  if (!["GET", "HEAD"].includes(request.method)) return unavailable(405);
  const url = new URL(request.url);
  const fixed = /^\/_releases\/([a-f0-9]{40})\/(.+)$/.exec(url.pathname);
  if (url.pathname.startsWith("/_releases/") && !fixed) return unavailable(404);
  const selected = fixed ? null : await selectChannelRelease(env, preference(request).channel);
  if (!fixed && !selected) return unavailable();
  const release = fixed ? await manifest(env, fixed[1], true) : await selected?.readManifest();
  const scoped = Boolean(release?.files["app-scope.json"]);
  if (!fixed && release) {
    const transition = appTransition(url, scoped);
    if (transition) return transition;
  }
  const name = url.pathname === "/app/sw.js" ? "sw.js" : url.pathname.slice(1);
  // Legacy public resources have exact names; unknown files are never HTML.
  const file = fixed?.[2] ?? (name === "sw.js" || name === "build.json" || name === "manifest.webmanifest" || /\.[a-z0-9]+$/i.test(name) || /^(?:assets|pdfjs|font|soundfont|playback|third-party)\//.test(name) ? name : "index.html");
  if (!file || file.includes("..") || file.includes("%") || file.startsWith("/") || file.startsWith("_")) return unavailable(404);
  const entry = release?.files[file];
  if (!release || !entry) return !fixed && file !== "index.html" ? await legacyAsset(request, env) ?? unavailable(404) : unavailable(404);
  const id = release.buildId;
  const shared = await sharedAlphaTabKey(release, file);
  const object = await env.FRONTEND_RELEASES!.get(shared ?? `releases/${id}/${file}`);
  if (!object || object.size !== entry.bytes || object.customMetadata?.sha256 !== entry.sha256) return unavailable(404);
  const verified = shared ? await object.arrayBuffer() : null;
  if (verified && (verified.byteLength !== entry.bytes || await releaseSha256(verified) !== entry.sha256)) return unavailable(404);
  const headers = new Headers({ ...security, "Content-Type": entry.contentType, "Content-Length": String(object.size), ETag: object.httpEtag,
    "Cache-Control": fixed ? "public, max-age=31536000, immutable" : "private, no-store", "X-Same-Page-Frontend": id });
  if (file === "sw.js") { headers.set("Service-Worker-Allowed", scoped ? "/app/" : "/"); headers.set("Cache-Control", "private, no-store"); }
  // Prefix paths are physical files, never directory/HTML redirects.
  if (file === "index.html") {
    headers.set("Content-Location", releasePrefix(id) + "index.html");
    headers.set("Permissions-Policy", appShellPermissions(url));
  }
  return new Response(request.method === "HEAD" ? null : verified ?? object.body, { headers });
}
