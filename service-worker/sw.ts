import { configuredAssetReader } from "../src/shared/public-asset-fetch";
import { defaultAppShellPermissions, withAppShellPermissions } from "../src/shared/app-shell-permissions";
import { ReleasePermission } from "./release-permission";
import { assetValid, cachedPlaybackManifest, playbackCachePrefix } from '../src/shared/playback-assets';
import { isPublicIntroMedia, publicIntroMedia } from "./public-intro-media";
import { isApiPath } from '../src/client/pwa-navigation';
import { ShellRuntime, type ManifestEntry } from './shell-runtime';
import { updateFailureReason } from '../src/shared/update-diagnostics';
declare const __SAME_PAGE_BUILD_ID__: string;
const scope = self as unknown as ServiceWorkerGlobalScope & { __WB_MANIFEST: ManifestEntry[] };
const manifest = (self as unknown as { __WB_MANIFEST: ManifestEntry[] }).__WB_MANIFEST;
declare const __SAME_PAGE_RELEASE_CHANNELS__: boolean;
const permission = new ReleasePermission(scope.location.origin, __SAME_PAGE_BUILD_ID__, typeof __SAME_PAGE_RELEASE_CHANNELS__ === "boolean" && __SAME_PAGE_RELEASE_CHANNELS__);
const download = new AbortController();
function installationProgress(progress: ShellRuntime['installProgress']) {
  return progress?.stage === 'downloading' && scope.registration.active && !download.signal.aborted
    ? { ...progress, cancellable: true } : progress;
}
let progressNotifications = Promise.resolve();
const runtime = new ShellRuntime(scope, manifest, __SAME_PAGE_BUILD_ID__, permission, undefined, progress => {
  progressNotifications = progressNotifications.then(async () => {
    const clients = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) try { client.postMessage({ type: 'SAME_PAGE_INSTALL_PROGRESS', progress: installationProgress(progress) }); } catch { /* Closing window. */ }
  }).catch(() => undefined);
});

// Advisory delivery must not hold a verified installation open indefinitely.
// Pages can query the latest progress snapshot if a notification is lost.
async function finishNotification(notification: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([notification, new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); })]);
  } finally { clearTimeout(timer); }
}

scope.addEventListener('install', event => event.waitUntil(runtime.install(download.signal).catch(async error => {
  // A standalone support page can observe a failed candidate even while an old
  // application shell remains active. Never export raw exceptions or asset URLs.
  const message = download.signal.aborted
    ? { type: 'SAME_PAGE_INSTALL_CANCELLED', buildId: __SAME_PAGE_BUILD_ID__ }
    : { type: 'SAME_PAGE_UPDATE_FAILURE', buildId: __SAME_PAGE_BUILD_ID__, reason: updateFailureReason(error) };
  const notification = scope.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
    for (const client of clients) {
      try { client.postMessage(message); }
      catch { /* A closing window must not prevent another page's diagnosis. */ }
    }
  }).catch(() => undefined);
  await finishNotification(notification);
  throw error;
}).finally(() => finishNotification(progressNotifications))));
scope.addEventListener('activate', event => event.waitUntil(runtime.activate()));
scope.addEventListener('message', event => {
  const type = event.data?.type;
  if (type === 'SAME_PAGE_INSTALL_PROGRESS') { event.ports[0]?.postMessage(installationProgress(runtime.installProgress)); return; }
  if (type === 'SAME_PAGE_CANCEL_INSTALL') {
    const accepted = event.data.buildId === __SAME_PAGE_BUILD_ID__ && installationProgress(runtime.installProgress)?.cancellable === true;
    if (accepted) download.abort();
    event.ports[0]?.postMessage(accepted);
    return;
  }
  if (type === 'SAME_PAGE_PLAYBACK_READY') { event.waitUntil(runtime.readyBuild(event.data.buildId, AbortSignal.timeout(15_000)).then(() => event.ports[0]?.postMessage({ buildId: event.data.buildId })).catch(() => event.ports[0]?.postMessage(null))); return; }
  if (type === 'SAME_PAGE_CHECK_SHELL') {
    if (typeof event.data.buildId !== 'string' || !/^(?:[a-f0-9]{7,40}|development)$/.test(event.data.buildId)) return;
    event.waitUntil((async () => {
      const own = await runtime.identity;
      const available = await runtime.availableBuild(event.data.buildId);
      event.ports[0]?.postMessage({ available, activeBuild: own.buildId, activeReady: own.buildId === event.data.buildId ? available : await runtime.availableBuild(own.buildId) });
      await runtime.collect();
    })().catch(() => event.ports[0]?.postMessage(null)));
    return;
  }
  if (type === 'SAME_PAGE_SHELL_IDENTITY') { event.waitUntil(runtime.identity.then(value => event.ports[0]?.postMessage(value))); return; }
  if (type === 'SAME_PAGE_COLLECT_SHELLS') { event.waitUntil(runtime.collect().then(async removed => event.ports[0]?.postMessage({ ...await runtime.identity, removed }))); return; }
  const confirmed = type === 'SAME_PAGE_CONFIRMED_UPDATE';
  if (!confirmed && type !== 'SAME_PAGE_SAFE_UPDATE') return;
  if (confirmed && (event.data.automatic !== false || event.data.buildId !== __SAME_PAGE_BUILD_ID__)) {
    event.ports[0]?.postMessage({ safe: false });
    return;
  }
  if (event.data.requested !== true) { event.ports[0]?.postMessage({ safe: false }); return; }
  event.waitUntil((async () => {
    try {
      const signal = AbortSignal.timeout(8_000);
      await permission.confirm();
      await runtime.ready(signal);
      const clients = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const confirm = async () => {
        const approvals = await Promise.all(clients.map(client => new Promise(resolve => {
          const channel = new MessageChannel();
          const timer = setTimeout(() => { channel.port1.close(); resolve(false); }, 1500);
          channel.port1.onmessage = reply => { clearTimeout(timer); channel.port1.close(); resolve(reply.data === true); };
          client.postMessage({ type: 'SAME_PAGE_UPDATE_PROBE', requested: true, automatic: event.data.automatic === true }, [channel.port2]);
        })));
        const current = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
        return !signal.aborted && approvals.every(Boolean) && current.every(client => clients.some(previous => previous.id === client.id));
      };
      // Reconfirm after every window answered: editing or a new window may have
      // appeared while another window was responding to the first round.
      // Only a manual retry for this build can waive the window votes.
      const safe = confirmed ? !signal.aborted : await confirm() && await confirm();
      if (!safe && !signal.aborted) {
        event.ports[0]?.postMessage({ safe: false, confirmBuild: __SAME_PAGE_BUILD_ID__ });
        return;
      }
      if (safe) { await permission.confirm(); await scope.skipWaiting(); }
      event.ports[0]?.postMessage({ safe });
    } catch (error) {
      const reason = error instanceof Error && error.message === 'release_target_changed' ? 'stale' : 'incomplete';
      event.ports[0]?.postMessage({ safe: false, reason });
    }
  })());
});

const readPublicAsset = configuredAssetReader(scope.location.origin);
async function playbackAsset(request: Request) {
  for (const name of await caches.keys()) {
    if (!name.startsWith(playbackCachePrefix)) continue;
    try {
      const build = decodeURIComponent(name.slice(playbackCachePrefix.length));
      const cache = await caches.open(name);
      const assets = await cachedPlaybackManifest(cache, build);
      if (!assets) continue;
      const entry = assets.entries.find(entry => new URL(entry.url, scope.location.origin).href === request.url);
      if (entry) {
        // Font/worklet requests carry different Origin/Accept headers. These
        // verified public bytes have one representation per immutable URL.
        const cached = await cache.match(entry.url);
        if (await assetValid(cached, entry)) return cached!;
        return await readPublicAsset(request.url, response => assetValid(response, entry), request.signal)
          .catch(() => new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } }));
      }
    } catch { /* Unknown or incomplete bundles do not authorize a response. */ }
  }
  return runtime.asset(request);
}

const animations = /^\/(?:_releases\/[a-f0-9]{40}\/)?assets\/(?:feature-overview|shared-layers|personal-layer|replace-pdf|offline-sync|every-device|player-overview|degrees|loop|singing-practice|rhythm-practice)-animation-[^/]+\.webp$/;
async function animation(request: Request) {
  const cache = await caches.open('same-page-home-animations');
  const cached = await cache.match(request);
  const stamp = Number(cached?.headers.get('x-same-page-cached-at')) || Date.parse(cached?.headers.get('Date') ?? '');
  if (cached && (!Number.isFinite(stamp) || Date.now() - stamp < 30 * 86400000)) return cached;
  const response = await fetch(request);
  if (response.status === 200 && /image\/webp/.test(response.headers.get('Content-Type') ?? '')) {
    const headers = new Headers(response.headers); headers.set('x-same-page-cached-at', String(Date.now()));
    await cache.put(request, new Response(await response.clone().arrayBuffer(), { headers }));
    const keys = await cache.keys();
    await Promise.all(keys.slice(0, Math.max(0, keys.length - 8)).map(key => cache.delete(key)));
  }
  return response;
}
scope.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== scope.location.origin) return;
  if (isPublicIntroMedia(url)) {
    event.respondWith(publicIntroMedia(event.request, work => event.waitUntil(work)));
    return;
  }
  if (isApiPath(url.pathname)) return;
  const staticAsset = url.pathname.startsWith("/_releases/") || /^\/(?:assets|pdfjs|font|soundfont|playback)\//.test(url.pathname) || /\.(?:m?js|css|wasm|pdf|xml|musicxml|mxl|png|webp|ico|woff2?|json|webmanifest|tgz|txt|map)$/i.test(url.pathname) || manifest.some(entry => new URL(entry.url, scope.registration.scope).pathname === url.pathname && url.pathname !== new URL(scope.registration.scope).pathname);
  if (animations.test(url.pathname)) event.respondWith(animation(event.request));
  else if (staticAsset) event.respondWith(playbackAsset(event.request));
  else if (event.request.mode === 'navigate') {
    // Preserve the host's explicit index URL canonicalization, also offline.
    // This is a new redirect response, never a fetched redirected HTML body.
    if (url.pathname === new URL('index.html', scope.registration.scope).pathname) {
      const canonical = new URL(scope.registration.scope); canonical.search = url.search;
      event.respondWith(Promise.resolve(Response.redirect(canonical.href, 307)));
    } else {
      // The verified root is shared by all routes. Adapt only the response
      // for this navigation, leaving the cached shell and recovery page intact.
      const response = runtime.navigation(event.request.headers.get("Accept-Language"))
        .then(shell => shell.ok && shell.headers.get("Permissions-Policy") === defaultAppShellPermissions
          ? withAppShellPermissions(shell, url) : shell);
      event.respondWith(response);
      event.waitUntil(response.then(() => runtime.auditAfterNavigation()));
    }
  }

});
