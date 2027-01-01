import { shellDownloadTimeoutMs } from "../src/shared/update-timing";
import { InstallProgressTracker } from './install-progress';
import type { InstallProgress } from '../src/shared/update-progress';
import { configuredAssetReader } from "../src/shared/public-asset-fetch";
import { networkFailure } from "../src/shared/read-transport";
import { recoveryPage } from "./recovery-page";
import { localeFromAcceptLanguage } from "../src/i18n/locales";
import { ReleasePermission } from "./release-permission";
import { assetValid, cachedPlaybackManifest, playbackAssetTypeValid, playbackCacheName, playbackCachePrefix, type PlaybackAsset } from '../src/shared/playback-assets';
import { isApiPath, appLaunchPath, legacyAppPath } from '../src/client/pwa-navigation';
import { applicationShellReleaseLimitBytes } from '../src/shared/update-diagnostics';
export interface ManifestEntry { url: string; revision: string | null; integrity: string; bytes: number; networkUrl?: string }
export interface ShellRecord { cacheName: string; buildId: string; created: number; complete: boolean; installing?: number; activated?: number; candidateOnly?: boolean; entries: ManifestEntry[] }
export interface ShellIdentity { cacheName: string; buildId: string }
type ReusableAsset = { cacheName: string; entry: ManifestEntry | PlaybackAsset; player: boolean };
export const shellReleaseLimit = applicationShellReleaseLimitBytes;
const probeType = 'SAME_PAGE_SHELL_IDENTITY';

export async function digest(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) {
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))));
}
// Include uncontrolled App tabs and pre-migration editors. Public documents
// have no update listener and must never be counted as a failed vote.
export async function appWindows(scope: ServiceWorkerGlobalScope, includeSupport = false) {
  const clients = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
  return clients.filter(client => {
    const { pathname, searchParams } = new URL(client.url);
    return (includeSupport && pathname === "/api/support/update") ||
      pathname.startsWith(appLaunchPath) || legacyAppPath.test(pathname) ||
      pathname === "/app" || (pathname === "/" && searchParams.has("join"));
  });
}

export async function identify(target: { postMessage(message: unknown, transfer: Transferable[]): void } | null | undefined, type = probeType): Promise<ShellIdentity | null | undefined> {
  if (!target) return null;
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); resolve(undefined); }, 750);
    channel.port1.onmessage = event => {
      clearTimeout(timer); channel.port1.close();
      const value = event.data;
      resolve(value && typeof value.buildId === 'string' && typeof value.cacheName === 'string' ? value : undefined);
    };
    try { target.postMessage({ type }, [channel.port2]); }
    catch { clearTimeout(timer); channel.port1.close(); resolve(undefined); }
  });
}

// This manager owns complete application/player releases and legacy public
// player bundles, never business storage.
export class ShellRuntime {
  readonly prefix: string;
  readonly registryName: string;
  readonly legacyPrefix: string;
  readonly identity: Promise<ShellIdentity>;
  private current: Promise<ShellRecord>;
  private repair?: Promise<void>;
  private assetRecords?: Promise<ShellRecord[]>;
  private audit?: Promise<void>;
  private collectAfterActivation = false;
  private progressSequence = 0;
  private progressSnapshot: InstallProgress | null = null;
  private progressPublishedAt = 0;
  private progressTimer?: ReturnType<typeof setTimeout>;
  private flushProgress = () => {
    clearTimeout(this.progressTimer); this.progressTimer = undefined;
    if (!this.progressSnapshot) return;
    this.progressPublishedAt = Date.now();
    try { this.notifyProgress(this.progressSnapshot); } catch { /* Presentation cannot fail installation. */ }
  };
  get installProgress() { return this.progressSnapshot; }
  private publishProgress = (value: Omit<InstallProgress, 'sequence'>) => {
    const changed = value.stage !== this.progressSnapshot?.stage;
    this.progressSnapshot = {...value,sequence:++this.progressSequence};
    if (changed || Date.now() - this.progressPublishedAt >= 200) {
      this.flushProgress();
    } else if (this.progressTimer === undefined) {
      this.progressTimer = setTimeout(this.flushProgress, 200 - (Date.now() - this.progressPublishedAt));
    }
  };
  private reuseIndex?: Promise<Map<string, ReusableAsset[]>>;
  constructor(private scope: ServiceWorkerGlobalScope, entries: ManifestEntry[], buildId: string, private permission?: ReleasePermission, private readAsset = configuredAssetReader(scope.location.origin), private notifyProgress: (progress: InstallProgress) => void = () => {}) {
    this.prefix = `same-page-shell-v2:${encodeURIComponent(scope.registration.scope)}:`;
    this.legacyPrefix = `same-page-shell-v1:${encodeURIComponent(scope.registration.scope)}:`;
    this.registryName = `same-page-shell-registry-v1:${encodeURIComponent(scope.registration.scope)}`;
    // vite-plugin-pwa appends its web manifest after transforms; discard an
    // untransformed duplicate only when a verified entry for that URL exists.
    const verifiedEntries = entries.filter(entry => entry.integrity || !entries.some(other => other.integrity && (new URL(other.url, scope.registration.scope).href === new URL(entry.url, scope.registration.scope).href || entry.url === 'manifest.webmanifest' && /(?:^|\/)manifest\.webmanifest$/.test(other.url))));
    const normalized = [...new Map(verifiedEntries.map(entry => {
      const url = new URL(entry.url, scope.registration.scope);
      if (url.origin !== scope.location.origin || isApiPath(url.pathname) || !/^sha256-[A-Za-z0-9+/]{43}=$/.test(entry.integrity) || !(entry.bytes >= 0)) throw new Error('invalid_shell_manifest');
      return [url.href, { ...entry, url: url.href }];
    })).values()].sort((a, b) => a.url.localeCompare(b.url));
    if (!normalized.some(entry => entry.url === scope.registration.scope)) throw new Error('missing_canonical_shell');
    this.current = digest(new TextEncoder().encode(JSON.stringify(normalized))).then(async hash => {
      const cacheName = this.prefix + encodeURIComponent(buildId) + ':' + encodeURIComponent(hash);
      const saved = await caches.open(this.registryName).then(cache => cache.match(this.key(cacheName))).then(response => response?.json()).catch(() => undefined) as ShellRecord | undefined;
      return { cacheName, buildId, entries: normalized, complete: saved?.complete === true,
        created: Number.isFinite(saved?.created) ? saved!.created : Date.now(),
        candidateOnly: Boolean(await caches.match(this.candidateKey(cacheName), { cacheName: this.registryName })),
        ...(Number.isFinite(saved?.activated) ? { activated: saved!.activated } : {}),
      };
    });
    this.identity = this.current.then(({ cacheName, buildId }) => ({ cacheName, buildId }));
    void this.identity.catch(() => undefined); // An install failure also rejects identity.
  }
  private key(name: string) { return new URL(`__same_page_shell__/${encodeURIComponent(name)}`, this.scope.registration.scope).href; }
  private candidateKey(name: string) { return new URL(`__same_page_candidate__/${encodeURIComponent(name)}`, this.scope.registration.scope).href; }
  private async save(record: ShellRecord) {
    // candidateOnly is derived from a deletion-only durable seal, not from a
    // best-effort activation metadata rewrite that may fail at quota.
    const saved = { ...record }; delete saved.candidateOnly;
    await (await caches.open(this.registryName)).put(this.key(record.cacheName), Response.json(saved));
  }
  private async permitDisplay(record: ShellRecord) {
    if (!record.candidateOnly) return;
    await (await caches.open(this.registryName)).delete(this.candidateKey(record.cacheName));
    record.candidateOnly = false;
  }
  async records() {
    const registry = await caches.open(this.registryName);
    const result: ShellRecord[] = [];
    for (const key of await registry.keys()) {
      try {
        const record = await (await registry.match(key))!.json() as ShellRecord;
        if ((!record.cacheName.startsWith(this.prefix) && !record.cacheName.startsWith(this.legacyPrefix)) || typeof record.buildId !== 'string' || !Number.isFinite(record.created) || !Array.isArray(record.entries)) continue;
        if (key.url !== this.key(record.cacheName) || !record.entries.some(entry => entry.url === this.scope.registration.scope)) continue;
        if (!record.entries.every(entry => /^sha256-[A-Za-z0-9+/]{43}=$/.test(entry.integrity) && Number.isFinite(entry.bytes) && entry.bytes >= 0 && new URL(entry.url).origin === this.scope.location.origin && !isApiPath(new URL(entry.url).pathname))) continue;
        const expected = (record.cacheName.startsWith(this.prefix) ? this.prefix : this.legacyPrefix) + encodeURIComponent(record.buildId) + ':' + encodeURIComponent(await digest(new TextEncoder().encode(JSON.stringify(record.entries))));
        if (record.cacheName === expected) {
          record.candidateOnly = Boolean(await registry.match(this.candidateKey(record.cacheName)));
          result.push(record);
        }
      } catch { /* Unknown records never authorize deletion of unrelated caches. */ }
    }
    return result;
  }
  private async valid(response: Response | undefined, entry: ManifestEntry) {
    const type = response?.headers.get('Content-Type') ?? '';
    if (entry.url === this.scope.registration.scope && !/text\/html/i.test(type)) return false;
    if (response?.redirected) return false;
    if (/\.(?:m?js)$/.test(entry.url) && !/(?:javascript|ecmascript)/i.test(type)) return false;
    if (/\.css$/.test(entry.url) && !/text\/css/i.test(type)) return false;
    if (/\.(?:woff2?|otf|eot|sf2)$/.test(entry.url) && (!response || !playbackAssetTypeValid(response, entry.url))) return false;
    return Boolean(response?.status === 200 && entry.integrity === `sha256-${await digest(await response.clone().arrayBuffer())}`);
  }

  private async obtain(entry: ManifestEntry, buildId: string, signal?: AbortSignal, progress?: InstallProgressTracker) {
    // Copy matching immutable bytes, never cache handles or another release's
    // revision bookkeeping. Legacy cleanup can then delete its copy safely.
    let response: Response | undefined;
    for (const name of await caches.keys()) {
      if (!name.startsWith(this.prefix) && !name.startsWith(this.legacyPrefix) && !(name.startsWith('workbox-') && name.includes('-precache-') && name.endsWith(this.scope.registration.scope))) continue;
      try {
        const candidate = await caches.match(entry.url, { cacheName: name, ignoreSearch: true });
        if (candidate && await this.valid(candidate, entry)) { response = candidate; break; }
      } catch { signal?.throwIfAborted(); /* A corrupt retained response is a miss. */ }
    }
    if (!response) {
      // Snapshot legacy cache keys under the collector's lock so opening a
      // source cannot recreate a namespace concurrently retired by collection.
      this.reuseIndex ??= this.locked(() => this.indexReusableAssets());
      const names = await caches.keys();
      for (const candidate of (await this.reuseIndex).get(entry.integrity) ?? []) {
        signal?.throwIfAborted();
        if (candidate.entry.bytes !== entry.bytes || !names.includes(candidate.cacheName)) continue;
        try {
          const cached = await caches.match(new URL(candidate.entry.url, this.scope.location.origin).href, { cacheName: candidate.cacheName });
          if (cached && (candidate.player ? playbackAssetTypeValid(cached, entry.url) && await assetValid(cached, entry) : await this.valid(cached, entry))) {
            response = cached; break;
          }
        } catch { signal?.throwIfAborted(); /* An unreadable old entry is a miss. */ }
      }
    }
    const reused = Boolean(response);
    if (!response) {
      const source = entry.networkUrl ?? entry.url;
      const manifestPath = `/_releases/${buildId}/playback/${buildId}/manifest.json`;
      const sealedManifest = /^[a-f0-9]{40}$/.test(buildId) && new URL(source, this.scope.location.origin).pathname === manifestPath;
      const policy = sealedManifest ? 'manifest' : 'asset';
      // A stalled response can be cancelled even before its first byte arrives.
      progress?.receive(entry, 0);
      response = await this.readAsset(source, response => this.valid(response, entry), signal, policy,
        progress ? bytes => progress.receive(entry, bytes) : undefined);
    }
    if (!await this.valid(response, entry)) throw new Error('shell_integrity_mismatch');
    // A constructed response cannot carry a network redirect flag or compressed
    // transfer headers after its decoded bytes have been read.
    const headers = new Headers(response.headers);
    headers.delete('content-encoding'); headers.delete('content-length'); headers.delete('vary');
    const normalized = new Response(await response.arrayBuffer(), { status: 200, headers });
    return { response: normalized, reused };
  }
  private async indexReusableAssets() {
    const result = new Map<string, ReusableAsset[]>();
    const add = (cacheName: string, entry: ManifestEntry | PlaybackAsset, player: boolean) => {
      const candidates = result.get(entry.integrity) ?? [];
      candidates.push({ cacheName, entry, player }); result.set(entry.integrity, candidates);
    };
    for (const record of await this.records()) for (const entry of record.entries) add(record.cacheName, entry, false);
    for (const name of await caches.keys()) {
      if (!name.startsWith(playbackCachePrefix)) continue;
      try {
        const build = decodeURIComponent(name.slice(playbackCachePrefix.length));
        const manifest = await cachedPlaybackManifest(await caches.open(name), build);
        for (const entry of manifest?.entries ?? []) add(name, entry, true);
      } catch { /* Legacy manifests are reuse hints, never readiness receipts. */ }
    }
    return result;
  }
  private async auditRelease(record: ShellRecord, repair?: { signal?: AbortSignal; progress?: InstallProgressTracker }) {
    const cache = await caches.open(record.cacheName);
    const progress = repair?.progress;
    const checkEntry = async (entry: ManifestEntry) => {
      repair?.signal?.throwIfAborted();
      const response = await cache.match(entry.url);
      const correctVersion = async (value: Response) => entry.url !== this.scope.registration.scope ||
        (await value.clone().text()).includes(`<meta name="same-page-build-id" content="${record.buildId}">`);
      if (response && await this.valid(response, entry) && await correctVersion(response)) { progress?.prepared(entry, true); return; }
      if (!repair) throw new Error('shell_incomplete');
      const {response: replacement, reused} = await this.obtain(entry, record.buildId, repair.signal, progress);
      if (!await correctVersion(replacement)) throw new Error('shell_version_mismatch');
      // After a failed WebKit install, put alone may resolve without a usable
      // entry. Delete the invalid record before repair; the full audit still
      // verifies that the replacement was actually stored.
      repair.signal?.throwIfAborted();
      await cache.delete(entry.url);
      await cache.put(entry.url, replacement);
      progress?.prepared(entry, reused);
    };
    // Bound network/crypto work without making mobile installation pay one RTT
    // per manifest entry. Finish in-flight writes before cleanup on failure.
    let next = 0, failure: { error: unknown } | undefined;
    await Promise.all(Array.from({ length: Math.min(4, record.entries.length) }, async () => {
      while (!failure && next < record.entries.length) {
        const entry = record.entries[next++];
        try { await checkEntry(entry); } catch (error) { failure ??= { error }; }
      }
    }));
    if (failure) throw failure.error;
  }

  private locked<T>(action: () => Promise<T>) {
    const locks = this.scope.navigator?.locks;
    return locks ? locks.request(this.prefix + 'lifecycle', action) : action();
  }
  async install(download?: AbortSignal) {
    this.reuseIndex = undefined;
    await this.permission?.confirm();
    const record = await this.current;
    if (record.entries.reduce((bytes, entry) => bytes + entry.bytes, 0) > shellReleaseLimit) throw new Error('shell_release_too_large');
    // The new installer owns its admission. An old active worker's obsolete
    // aggregate budget must not prevent a direct upgrade.
    let existing: boolean | undefined;
    try {
      await this.locked(async () => {
        existing = (await caches.keys()).includes(record.cacheName);
        if (!existing) {
          await (await caches.open(this.registryName)).put(this.candidateKey(record.cacheName), new Response('1'));
          record.candidateOnly = true;
        }
        record.installing = Date.now();
        await this.save(record);
      });
      // Protect a resumed candidate before asking the active worker to collect.
      if (this.scope.registration.active) await identify(this.scope.registration.active, 'SAME_PAGE_COLLECT_SHELLS');
      for (let attempt = 0; ; attempt++) {
        try {
          const progress = new InstallProgressTracker(record.buildId, record.entries.reduce((n,e)=>n+e.bytes,0), this.publishProgress);
          const timeout = AbortSignal.timeout(shellDownloadTimeoutMs);
          const signal = download ? AbortSignal.any([download, timeout]) : timeout;
          await this.auditRelease(record, { signal, progress });
          // Fence late reads before entering the non-cancellable commit.
          download?.throwIfAborted();
          progress.finish('verifying');
          await this.locked(async () => {
            await this.auditRelease(record);
            await this.permission?.confirm();
            delete record.installing; record.complete = true; await this.save(record);
          });
          progress.finish('ready');
          break;
        } catch (error) {
          download?.throwIfAborted();
          if (attempt || !error || typeof error !== 'object' || !('name' in error) || error.name !== 'QuotaExceededError' || !await this.requestCollection()) throw error;
        }
      }
    } catch (error) {
      clearTimeout(this.progressTimer); this.progressTimer = undefined;
      await this.locked(async () => {
        if (existing === false && !networkFailure(error)) {
          await caches.delete(record.cacheName);
          await (await caches.open(this.registryName)).delete(this.key(record.cacheName));
          await (await caches.open(this.registryName)).delete(this.candidateKey(record.cacheName));
        } else if (existing !== undefined) {
          delete record.installing; record.complete = false; await this.save(record).catch(() => undefined);
        }
      }).catch(() => undefined); // Preserve the original quota/download failure.
      throw error;
    }
  }
  private async requestCollection() {
    const active = this.scope.registration.active;
    if (!active) return false;
    return new Promise<boolean>(resolve => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => { channel.port1.close(); resolve(false); }, 1500);
      channel.port1.onmessage = event => {
        clearTimeout(timer); channel.port1.close(); resolve(event.data?.removed > 0);
      };
      try { active.postMessage({ type: 'SAME_PAGE_COLLECT_SHELLS' }, [channel.port2]); }
      catch { clearTimeout(timer); channel.port1.close(); resolve(false); }
    });
  }
  async ready(signal?: AbortSignal) {
    if (!this.repair) this.repair = (async () => {
      this.reuseIndex = undefined;
      const record = await this.current;
      try { await this.auditRelease(record, { signal }); }
      catch (error) { record.complete = false; throw error; }
      // Readiness of an already installed shell depends on verified bytes,
      // not on spare quota for refreshing its bookkeeping. Installation still
      // requires its registry commit before the candidate can become waiting.
      record.complete = true; await this.save(record).catch(() => undefined);
    })().finally(() => { this.repair = undefined; });
    return this.repair;
  }
  async readyBuild(buildId: string, signal?: AbortSignal) {
    const current = await this.current;
    if (current.buildId === buildId) return this.ready(signal);
    for (const record of await this.records()) {
      if (record.buildId !== buildId || !record.complete || !this.displayable(record)) continue;
      try { await this.auditRelease(record); return; } catch { /* Try a retained matching shell. */ }
    }
    throw new Error('matching_shell_unavailable');
  }
  async availableBuild(buildId: string) {
    const current = await this.current;
    const records = [current, ...(await this.records()).filter(record => record.cacheName !== current.cacheName && this.displayable(record))];
    for (const record of records) {
      if (record.buildId !== buildId || !record.complete || !this.displayable(record) || !(await caches.keys()).includes(record.cacheName)) continue;
      try {
        await this.auditRelease(record);
        return true;
      } catch { /* A lost or unavailable shell is a recovery condition. */ }
    }
    return false;
  }
  async activate() {
    // If storage was externally lost after install, remain able to serve a
    // complete rollback shell or a retry page. Do not fail activation itself.
    const permitted = await this.ready(AbortSignal.timeout(15_000)).then(() => this.permission ? this.permission.activate() : true).catch(() => false);
    const record = await this.current;
    await this.locked(async () => { if (permitted) await this.permitDisplay(record); record.activated = Date.now(); await this.save(record); }).catch(() => undefined);
    // Cache collection probes other windows and verifies retained releases.
    // The browser queues the new document until activation finishes.
    this.collectAfterActivation = true;
  }
  private async references() {
    const { active, waiting, installing } = this.scope.registration;
    const roles = await Promise.all([active, waiting, installing].map(worker => identify(worker)));
    if (roles.some(role => role === undefined)) return null;
    const own = await this.identity;
    if (roles[0]?.cacheName !== own.cacheName) return null;
    const clients = await appWindows(this.scope);
    const pages = await Promise.all(clients.map(client => identify(client, 'SAME_PAGE_SHELL_PROBE')));
    const knownPages = pages.some(page => !page) ? null : pages as ShellIdentity[];
    const current = await appWindows(this.scope);
    if (current.some(client => !clients.some(previous => previous.id === client.id))) return null;
    return { roles: roles.filter(Boolean) as ShellIdentity[], pages: knownPages };
  }
  private displayable(record: ShellRecord) {
    return record.cacheName.startsWith(this.legacyPrefix) || record.candidateOnly !== true;
  }
  async collect(): Promise<number> {
    if (!this.scope.navigator?.locks) return 0;
    return this.locked(() => this.collectLocked());
  }
  private async collectLocked() {
    const candidates = await this.records(); // Fixed snapshot excludes future installers.
    const references = await this.references();
    if (!references) return 0;
    const known = references.pages !== null && references.pages.every(page => candidates.some(record => record.buildId === page.buildId));
    const keep = new Set(references.roles.map(role => role.cacheName));
    for (const page of references.pages ?? []) {
      candidates.filter(record => record.buildId === page.buildId).forEach(record => keep.add(record.cacheName));
    }
    for (const record of candidates) {
      // Legacy pages cannot be retrofitted with restore guards. Preserve their
      // fixed namespace; only v2 releases participate in the new retention rule.
      if (record.cacheName.startsWith(this.legacyPrefix) ||
          record.installing && Date.now() - record.installing < 330_000) keep.add(record.cacheName);
    }
    const own = await this.identity;
    // One historical rollback, even if already retained for a live page. Never
    // count a complete but never-displayed waiting candidate as a rollback.
    for (const previous of candidates.filter(record => record.complete && this.displayable(record) && record.cacheName !== own.cacheName).sort((a, b) => b.created - a.created)) {
      try { await this.auditRelease(previous); keep.add(previous.cacheName); break; } catch { /* Try another verified historical release. */ }
    }
    let removed = 0;
    for (const record of candidates.filter(record => !keep.has(record.cacheName))) {
      // Unknown windows defer historical retirement, but cannot have displayed
      // a v2 abandoned candidate: v2 navigation never falls back to one.
      if (!known && this.displayable(record)) continue;
      const latest = await this.references();
      if (!latest) return removed;
      if (latest.roles.some(role => role.cacheName === record.cacheName) || latest.pages?.some(page => page.buildId === record.buildId)) continue;
      if (this.displayable(record) && (latest.pages === null || latest.pages.some(page => !candidates.some(item => item.buildId === page.buildId)))) continue;
      if (await caches.delete(record.cacheName)) removed++;
      if (!candidates.some(other => keep.has(other.cacheName) && other.buildId === record.buildId)) await caches.delete(playbackCacheName(record.buildId));
      await (await caches.open(this.registryName)).delete(this.key(record.cacheName));
      await (await caches.open(this.registryName)).delete(this.candidateKey(record.cacheName));
      this.assetRecords = undefined;
    }
    return removed;
  }
  async navigation(acceptLanguage?: string | null) {
    const record = await this.current;
    try {
      const offline = this.scope.navigator?.onLine === false;
      // Offline starts still require the last committed display receipt.
      if (offline && this.permission && !await this.permission.permits(record.buildId)) throw new Error("release_not_permitted");
      const cache = await caches.open(record.cacheName);
      // A sealed manifest was fully audited at install/activation. Check all
      // required keys before returning HTML, and verify the actual root bytes.
      // Every served asset is separately hashed; a full wake-up audit runs after
      // the response instead of blocking its first byte on 6+ MiB of reads.
      const present = new Set((await cache.keys()).map(key => key.url));
      const root = record.entries.find(entry => entry.url === this.scope.registration.scope)!;
      const readShell = async () => {
        const response = await cache.match(root.url);
        return response && await this.valid(response, root) ? response : undefined;
      };
      let shell = record.complete && record.entries.every(entry => present.has(entry.url)) ? await readShell() : undefined;
      const cached = shell && record.activated && !record.candidateOnly;
      if (!shell) {
        // Repair can fetch assets. Do not repair a shell we cannot show.
        if (!offline && this.permission && !await this.permission.permits(record.buildId)) throw new Error('release_not_permitted');
        await this.ready(AbortSignal.timeout(10_000));
        // Eviction can race the repair. Verify the response we actually serve.
        shell = await readShell();
        if (!shell) throw new Error('shell_disappeared');
      }
      // For a healthy shell, this locked check is the only release readback.
      await this.permission?.displayed(record.buildId, cached ? "cached-navigation" : "normal");
      if (record.candidateOnly) await this.locked(() => this.permitDisplay(record));
      return shell;
    } catch {
      for (const previous of (await this.records().catch(() => [])).filter(r => r.complete && this.displayable(r) && r.cacheName !== record.cacheName).sort((a, b) => b.created - a.created)) {
        try {
          if (this.permission && !await this.permission.permits(previous.buildId)) continue;
          await this.auditRelease(previous);
          const shell = await (await caches.open(previous.cacheName)).match(this.scope.registration.scope);
          if (shell) { await this.permission?.displayed(previous.buildId); this.assetRecords = undefined; return shell; }
        } catch { /* Try another complete retained release; never a mixed shell. */ }
      }
      return new Response(recoveryPage(localeFromAcceptLanguage(acceptLanguage)), { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
    }
  }
  auditAfterNavigation() {
    this.audit ??= (async () => {
      await this.ready(AbortSignal.timeout(30_000)).catch(() => undefined);
      if (this.collectAfterActivation) await this.collect().catch(() => undefined);
    })();
    return this.audit;
  }
  async asset(request: Request): Promise<Response> {
    try { return await this.cachedAsset(request); } catch { return this.networkAsset(request); }
  }
  private async cachedAsset(request: Request) {
    const url = new URL(request.url); url.search = '';
    const current = await this.current;
    this.assetRecords ??= this.records().catch(error => { this.assetRecords = undefined; throw error; });
    const records = [current, ...(await this.assetRecords).filter(record => record.cacheName !== current.cacheName)];
    for (const record of records) {
      const entry = record.entries.find(entry => entry.url === url.href);
      if (!entry) continue;
      const cached = await caches.match(url.href, { cacheName: record.cacheName });
      if (cached && await this.valid(cached, entry)) return cached;
      if (record.cacheName === current.cacheName) {
        try {
          const {response: repaired} = await this.obtain(entry, record.buildId, AbortSignal.timeout(10_000));
          await (await caches.open(record.cacheName)).put(url.href, repaired.clone());
          return repaired;
        } catch { /* Retained/legacy assets can still satisfy an old document. */ }
      }
    }
    for (const name of await caches.keys()) {
      if (!name.startsWith('workbox-') || !name.includes('-precache-') || !name.endsWith(this.scope.registration.scope)) continue;
      const cached = await (await caches.open(name)).match(url.href, { ignoreSearch: true });
      if (cached?.status === 200 && !/text\/html/i.test(cached.headers.get('Content-Type') ?? '')) return cached;
    }
    return this.networkAsset(request);
  }
  private async networkAsset(request: Request) {
    try {
      const response = await fetch(request);
      if (/text\/html/i.test(response.headers.get('Content-Type') ?? '')) return new Response(null, { status: 404 });
      return response;
    } catch { return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } }); }
  }
}
