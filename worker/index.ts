export { NoteEvents } from "./annotations/live";
import { appTransition, website } from "./website";
import { publicIntroPath } from "../src/shared/public-intro-paths";
import { servePublicIntro } from "./public-intro";
import { isApiPath, legacyAppPath, workerAssetPath } from "../src/client/pwa-navigation";
import { legacyAsset, serveReleaseAsset } from "./releases/assets";
import { releaseRoutes } from "./releases/routes";
import { serveStaticAppShell, serveStaticAsset } from "./static-assets";
import { updateDiagnosticRoutes } from "./support/update-diagnostics";
import { announcementRoutes } from "./announcements";
import { eventRoutes } from "./events/routes";
import { cleanupPendingMaterials, materialsRoutes } from "./materials/routes";
import { adminRoutes } from './admin/routes';
import { adminDiagnosticRoutes } from './admin/diagnostic-routes';
import { cleanupAdminXml } from './admin/cleanup';
import { AttachmentError } from "./attachments/storage";
import { attachmentRoutes } from "./attachments/routes";
import { androidReleaseRoutes } from "./android-release";
import { trialRoutes } from "./choirs/trial-routes";
import { paddleLiveRoutes } from "./billing/live-routes";
import { liveSettings } from "./billing/paddle-live";
import { paddlePaymentLinkRoutes } from "./billing/payment-link";
import { reconcileLiveEntitlements } from "./billing/live-entitlements";
import { paddleSandboxRoutes } from "./billing/sandbox-routes";
import { visitRoutes, cleanupDriveVisits } from "./choirs/visits";
import { sightSingingRoutes } from './choirs/sight-singing';
import { rhythmResultRoutes } from './choirs/rhythm-results';
import { sightSingingResultRoutes } from './choirs/sight-singing-results';
import { driveUsageRoutes } from "./admin/drive-usage";
import { excludeDeletedResources } from "./choirs/deleted-access";
import { permissionRoutes } from "./permissions/routes";
import { cleanupAnnotationLayers } from "./annotations/cleanup";
import { driveSettingsRoutes } from "./choirs/settings";
import { cleanupLifecycles } from "./lifecycle/cleanup";
import { lifecycleRoutes } from "./lifecycle/routes";
import { Hono } from "hono";
import { connectionBoundary } from "./connection/boundary";
import { connectionRoutes } from "./connection/routes";
import { connectionOrigins } from "./connection/config";

import { buildId } from "../src/shared/build";
import { pricingMarketPath } from "../src/shared/connection";
import { healthResponseSchema } from "../src/shared/health";
import { goRegionalPricing } from "../src/shared/drive-paid-plans";
import { annotationRoutes } from "./annotations/routes";
import { AuthorizationError } from "./auth/authorization";
import { handleAuthRequest } from "./auth/handler";
import { choirRoutes } from "./choirs/routes";
import type { AppEnvironment, Env } from "./env";
import { diagnosticReportRoutes, cleanupDiagnosticReports } from "./diagnostic-reports";
import { diagnosticMiddleware, logFailure } from "./diagnostics";
import { serverTimingMiddleware } from "./performance/server-timing";
import { cleanupScoreStorage } from "./scores/cleanup";
import { assistantRoutes } from "./assistant/routes";
import { qualityRoutes } from "./assistant/quality";
import { scoreRoutes } from "./scores/routes";
import { cleanupRateLimits } from "./security/rate-limit";
import { cleanupTranscriptionJobs, sweepTranscriptions, transcriptionRoutes } from "./transcription/routes";

const app = new Hono<AppEnvironment>();

app.use("*", async (c, next) => {
  const url = new URL(c.req.url);
  const path = url.pathname;
  await next();
  if (isApiPath(path) || path === "/app" || path.startsWith("/app/") || legacyAppPath.test(path) ||
      path.startsWith("/_releases/") || path === "/index.html" || (path === "/" && url.searchParams.has("join"))) {
    c.header("X-Robots-Tag", "noindex, nofollow");
  }
});

app.use("*", async (c, next) => {
  const path = new URL(c.req.url).pathname;
  if (path === publicIntroPath || path.startsWith(publicIntroPath + "/")) return servePublicIntro(c.req.raw, c.env.FRONTEND_RELEASES);
  const worker = workerAssetPath(path);
  if (worker) {
    const request = new Request(new URL(worker, c.req.url), c.req.raw);
    if (c.env.RELEASE_CHANNELS_ENABLED === "true") return serveReleaseAsset(request, c.env);
    const local = worker.replace(/^\/_releases\/[a-f0-9]{40}\//, "/");
    return serveStaticAsset(new Request(new URL(local, c.req.url), request), c.env.ASSETS);
  }
  // A fresh browser profile may not have an active share handler yet.
  // Discard the body without parsing it and offer manual paste.
  if (path === "/app/tools/share" && c.req.method === "POST") return c.redirect("/app/tools?share=paste", 303);
  const site = await website(c.req.raw, c.env);
  if (site) return site;
  if ((c.env.RELEASE_CHANNELS_ENABLED === "true" || path.startsWith("/_releases/") && Boolean(c.env.FRONTEND_RELEASES) && !c.env.PERFORMANCE_TEST_DELAY_MS) && !isApiPath(path) && !path.startsWith("/.well-known/")) return serveReleaseAsset(c.req.raw, c.env);
  const transition = appTransition(new URL(c.req.url), true);
  if (transition) return transition;
  if (path === "/app/sw.js") return serveStaticAsset(new Request(new URL("/sw.js", c.req.url), c.req.raw), c.env.ASSETS);
  if (path.startsWith("/.well-known/")) return serveStaticAsset(c.req.raw, c.env.ASSETS);
  await next();
});
for (const path of ['/assets/*', '/pdfjs/*', '/font/*', '/soundfont/*', '/playback/*', '/third-party/*', '/_releases/*']) {
  app.all(path, async c => {
    const url = new URL(c.req.url);
    const match = /^\/_releases\/([a-f0-9]{40})\/(.*)$/.exec(url.pathname);
    if (match) {
      // The fixed precache URL must not inherit a join query on the alias.
      if (match[2] === 'index.html') return serveStaticAppShell(new Request(new URL('/', url), c.req.raw), c.env.ASSETS);
      url.pathname = '/' + match[2];
    }
    const response = await serveStaticAsset(new Request(url, c.req.raw), c.env.ASSETS);
    return response.status === 404 ? await legacyAsset(c.req.raw, c.env) ?? response : response;
  });
}

app.use("/api/*", diagnosticMiddleware, serverTimingMiddleware);
app.use("/api/*", async (context, next) => {
  const origin = context.req.header("Origin");
  const allowedOrigins = connectionOrigins(context.env) ?? [new URL(context.env.BETTER_AUTH_URL).origin];
  if (!context.req.path.startsWith("/api/auth/") && !["GET", "HEAD", "OPTIONS"].includes(context.req.method) && origin && !allowedOrigins.includes(origin)) {
    return context.json({ error: "forbidden" }, 403);
  }
  await next();
});

app.get("/api/health", (context) => {
  return context.json(
    healthResponseSchema.parse({
      status: "ok",
      service: "same-page",
      runtime: "cloudflare-worker",
      buildId,
    }),
  );
});

app.get(pricingMarketPath, context => {
  const market = context.req.raw.cf?.country === goRegionalPricing.china.country ? "china" : "international";
  const catalog = liveSettings(context.env, context.req.url, context.req.header("Origin"))?.catalog;
  // Publish reference quotes only. Price IDs and credentials stay in the Worker.
  return context.json({ market, catalog: catalog ? {
    version: catalog.version, go: catalog.go?.pricing, plus: catalog.plus?.pricing,
  } : null }, 200, { "Cache-Control": "private, no-store" });
});

app.on(["GET", "POST"], "/api/auth/*", handleAuthRequest);
app.route("/api/connection", connectionRoutes);

app.route("/api", releaseRoutes);
app.route("/api", androidReleaseRoutes);
app.route("/api", updateDiagnosticRoutes);
app.route("/api", paddlePaymentLinkRoutes);

app.use("/api/*", excludeDeletedResources);
app.route("/api", adminRoutes);
app.route("/api", adminDiagnosticRoutes);
app.route("/api", trialRoutes);
app.route("/api", paddleSandboxRoutes);
app.route("/api", paddleLiveRoutes);
app.route("/api", visitRoutes);
app.route("/api", sightSingingRoutes);
app.route("/api", sightSingingResultRoutes);
app.route("/api", rhythmResultRoutes);
app.route("/api", driveUsageRoutes);
app.route("/api", diagnosticReportRoutes);
app.route("/api", permissionRoutes);
app.route("/api", lifecycleRoutes);
app.route("/api", choirRoutes);
app.route("/api", driveSettingsRoutes);
app.route("/api", scoreRoutes);
app.route("/api", assistantRoutes);
app.route("/api", qualityRoutes);
app.route("/api", transcriptionRoutes);
app.route("/api", materialsRoutes);
app.route("/api", announcementRoutes);
app.route("/api", eventRoutes);
app.route("/api", attachmentRoutes);
app.route("/api", annotationRoutes);

app.notFound((c) => isApiPath(new URL(c.req.url).pathname) ? c.json({ error: "not_found" }, 404) : serveStaticAppShell(c.req.raw, c.env.ASSETS));

app.onError((error, context) => {
  if (error instanceof AttachmentError) return context.json({ error: error.code }, error.status);
  if (error instanceof Error) {
    const messages: string[] = [];
    let cause: unknown = error;
    for (let depth = 0; cause instanceof Error && depth < 5; depth++, cause = cause.cause) messages.push(cause.message);
    const code = ["admin_storage_limit_reached", "admin_access_revoked", "xml_publication_conflict", "attachment_conflict", "platform_storage_limit_reached", "free_drive_limit_reached", "owned_drive_limit_reached", "member_limit_reached", "score_limit_reached", "resource_deleted", "attachment_limit_reached", "choir_storage_quota_exceeded"].find(code => messages.some(message => message.includes(code)));
    if (code) return context.json({ error: code }, code === "admin_access_revoked" ? 403 : 409);
  }
  if (error instanceof Error && error.message.includes("owner_requires_transfer")) {
    return context.json({ error: "owner_requires_transfer" }, 409);
  }
  if (error instanceof Error && /annotation_permission_revoked|upload_permission_revoked/.test(error.message)) return context.json({ error: "forbidden" }, 403);
  if (error instanceof AuthorizationError) {
    return context.json({ error: "forbidden" }, 403);
  }
  return context.json({ error: "internal_error" }, 500);
});

export default {
  fetch(request: Request, env: Env, context?: ExecutionContext) {
    return connectionBoundary(request, env, context, async (routed, bindings) => app.fetch(routed, bindings, context));
  },
  scheduled(_controller, env, context) {
    if (_controller.cron === "* * * * *") { context.waitUntil(sweepTranscriptions(env)); return; }
    context.waitUntil(cleanupTranscriptionJobs(env.DB));
    context.waitUntil(cleanupDriveVisits(env.DB));
    context.waitUntil(env.DB.batch(reconcileLiveEntitlements(env.DB, null)));
    context.waitUntil(cleanupPendingMaterials(env.DB));
    context.waitUntil(env.DB.prepare("DELETE FROM connection_exchanges WHERE expires_at <= ?").bind(Date.now()).run());
    context.waitUntil(cleanupAnnotationLayers(env.DB).catch(() => {
      logFailure("storage", "cleanup", 500, crypto.randomUUID());
      throw new Error("annotation_layer_cleanup_failed");
    }));
    context.waitUntil(cleanupDiagnosticReports(env.DB).catch(() => {
      logFailure("storage", "cleanup", 500, crypto.randomUUID());
      throw new Error("diagnostic_report_cleanup_failed");
    }));
    context.waitUntil(cleanupAdminXml(env).then(() => cleanupScoreStorage(env)).catch(() => {
      logFailure("storage", "cleanup", 500, crypto.randomUUID());
      throw new Error("score_storage_cleanup_failed");
    }));
    context.waitUntil(cleanupLifecycles(env).catch(() => {
      logFailure("auth", "cleanup", 500, crypto.randomUUID());
      throw new Error("user_lifecycle_cleanup_failed");
    }));
    context.waitUntil(cleanupRateLimits(env.DB).catch(() => {
      logFailure("auth", "cleanup", 500, crypto.randomUUID());
      throw new Error("rate_limit_cleanup_failed");
    }));
  },
} satisfies ExportedHandler<Cloudflare.Env>;
