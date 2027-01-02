import { readAttempt, readBodyChunks, readWithBackup, networkFailure, gatewayFailure } from "../../shared/read-transport";
import { connectionPath, configuredRoutes, isPublicConnectionPath, pricingMarketPath, type ConnectionMode, type ConnectionOrigins, type ConnectionRoute } from "../../shared/connection";

import { completeGuestAdmission, guestEntryBudgetMs } from "./guest-admission";
import { untilAborted } from "../platform/abortable";

export type EntryReadiness = "unknown" | "ready" | "unprepared" | "conflict";
export interface RouteHealth { state: "unknown" | "reachable" | "unreachable"; checkedAt: number | null; latency: number | null }
export interface HealthSample { at: number; state: "reachable" | "unreachable"; latency: number | null }
export interface ManualConnection { route: ConnectionRoute; expiresAt: number }
export interface ConnectionSnapshot {
  samples: Record<ConnectionRoute, readonly HealthSample[]>;
  attempting: ConnectionRoute | null;
  mode: ConnectionMode;
  active: ConnectionRoute;
  checking: boolean;
  preparing: boolean;
  browserOfflineAt: number;
  routesExhausted: boolean;
  health: Record<ConnectionRoute, RouteHealth>;
  identity: Record<ConnectionRoute, EntryReadiness>;
}
export interface ConnectionOptions {
  origins: ConnectionOrigins;
  pageOrigin: string;
  initialRoute?: ConnectionRoute;
  send: typeof fetch;
  now?: () => number;
  random?: () => number;
  changedIdentity?: (sessionId: string | null) => void;
  changedMode?: (selection: ManualConnection | null) => void;
  sessionId?: string | null;
}
const entryVerificationMs = 3000;
const readAttemptMs = 4000;
const recentReadMs = 120_000;
const manualModeMs = 2 * 60 * 60 * 1000;
const isBusinessPath = (path: string) => path === pricingMarketPath ||
  (!path.startsWith("/api/auth/") && path !== "/api/client-release" && !isPublicConnectionPath(path));
const emptyHealth = (): RouteHealth => ({ state: "unknown", checkedAt: null, latency: null });
const abortError = () => new DOMException("Connection identity changed", "AbortError");
const routeFailure = (error: unknown) => networkFailure(error) ||
  error instanceof EntryStatusError && gatewayFailure(error.status);
class EntryStatusError extends Error {
  constructor(readonly status: number) { super("entry_status_unavailable"); }
}
export class EntryIdentityConflictError extends Error {
  constructor() { super("entry_identity_conflict"); this.name = "EntryIdentityConflictError"; }
}

// One controller per page. Business callers keep ownership of reconciliation
// and idempotency; only reads and the explicitly stateless guest admission
// endpoint can fail over. Submitted business writes are never replayed.
export class ConnectionController {
  private snapshot: ConnectionSnapshot = { browserOfflineAt: 0, samples: { direct: [], backup: [], backup2: [] }, attempting: null, mode: "auto", active: "direct", checking: false, preparing: false, routesExhausted: false,
    health: { direct: emptyHealth(), backup: emptyHealth(), backup2: emptyHealth() }, identity: { direct: "unknown", backup: "unknown", backup2: "unknown" } };
  private routeRevision = 0;
  private recoveryRevision = 0;
  private attemptToken: object | null = null;
  private sampling: Promise<void> | null = null;
  private samplingSignal: AbortSignal | null = null;
  private listeners = new Set<() => void>();
  private failures = { direct: 0, backup: 0, backup2: 0 };
  private cooldown = { direct: 0, backup: 0, backup2: 0 };
  private recentReads: Partial<Record<ConnectionRoute, number>> = {};
  readonly routes: readonly ConnectionRoute[];
  private recovery: number | null = null;
  private generation = 0;
  private sessionId: string | null;
  private preparation: Promise<void> | null = null;
  private preparationAbort = new AbortController();
  private probe: Promise<void> | null = null;
  private probeGeneration = 0;
  private guestPreparation: Promise<void> | null = null;
  private admissionAbort = new AbortController();
  private lastForegroundProbe = 0;
  private now: () => number;
  private random: () => number;
  private modeExpiresAt: number | null = null;
  private modeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private options: ConnectionOptions) {
    this.routes = configuredRoutes(options.origins);
    if (options.initialRoute && this.routes.includes(options.initialRoute)) this.snapshot.active = options.initialRoute;
    this.sessionId = options.sessionId ?? null;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
  }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(change: Partial<ConnectionSnapshot>) {
    // Confirmation wins over every still-running attempt to that same route.
    // An attempt towards a different target remains meaningful.
    if (change.active && change.active === this.snapshot.attempting) {
      this.attemptToken = null;
      change = { ...change, attempting: null };
    }
    if (change.active && change.active !== this.snapshot.active) this.routeRevision++;
    this.snapshot = { ...this.snapshot, ...change };
    this.listeners.forEach(listener => listener());
  }
  // Fence display evidence across offline events, even while the panel is unmounted.
  noteBrowserOffline = () => this.update({ browserOfflineAt: this.now() });
  private beginAttempt(route: ConnectionRoute) {
    if (route === this.snapshot.active) return null;
    const token = {};
    this.attemptToken = token;
    this.update({ attempting: route });
    return token;
  }
  private endAttempt(token: object | null) {
    if (token && this.attemptToken === token) { this.attemptToken = null; this.update({ attempting: null }); }
  }
  setMode(mode: ConnectionMode) {
    const selection = mode !== "auto" && this.routes.includes(mode) ? { route: mode, expiresAt: this.now() + manualModeMs } : null;
    this.restoreMode(selection);
    this.options.changedMode?.(selection);
  }
  restoreMode(selection: ManualConnection | null) {
    const now = this.now();
    const manual = selection && this.routes.includes(selection.route) && Number.isFinite(selection.expiresAt) && selection.expiresAt > now ? selection : null;
    const mode = manual?.route ?? "auto";
    const active = manual?.route ?? this.availableRoute();
    clearTimeout(this.modeTimer);
    this.modeExpiresAt = manual?.expiresAt ?? null;
    if (manual) this.scheduleModeExpiry(manual.expiresAt - now);
    if (mode === this.snapshot.mode && active === this.snapshot.active) return;
    this.generation++;
    this.attemptToken = null;
    this.preparationAbort.abort();
    this.preparationAbort = new AbortController();
    this.preparation = null;
    this.recovery = null;
    this.update({ mode, active, attempting: null, preparing: false, routesExhausted: false });
  }
  private scheduleModeExpiry(delay: number) {
    this.modeTimer = setTimeout(() => {
      this.expireMode();
      if (this.modeExpiresAt !== null) this.scheduleModeExpiry(this.modeExpiresAt - this.now());
    }, delay);
  }
  expireMode = () => {
    if (this.modeExpiresAt !== null && this.modeExpiresAt <= this.now()) this.restoreMode(null);
  };
  private availableRoute(): ConnectionRoute {
    if (this.cooldown[this.snapshot.active] <= this.now()) return this.snapshot.active;
    return this.availableAlternatives(this.snapshot.active)[0] ?? this.snapshot.active;
  }
  private availableAlternatives(excluded: ConnectionRoute) {
    const now = this.now();
    const routes = this.routes.filter(route => route !== excluded && this.cooldown[route] <= now);
    const recent = (route: ConnectionRoute) => {
      const success = this.recentReads[route];
      return success !== undefined && now - success <= recentReadMs ? success : Number.MIN_SAFE_INTEGER;
    };
    // Route IDs do not establish a backup priority. Shuffle an equal pair
    // before stable sorting, so cold starts do not always select the same one.
    if (routes[0] === "backup" && routes[1] === "backup2" && recent("backup") === recent("backup2") && this.random() < .5) routes.reverse();
    return routes.sort((a, b) => {
      if (a === "direct") return -1;
      if (b === "direct") return 1;
      return recent(b) - recent(a);
    });
  }
  private preferredRoute() {
    return this.snapshot.mode === "auto" ? this.availableRoute() : this.snapshot.mode;
  }
  endpoint(path: string, route = this.snapshot.active) {
    const url = new URL(path, this.options.pageOrigin);
    if (url.origin !== this.options.pageOrigin || !url.pathname.startsWith("/api/") || url.pathname.startsWith("/api/_entry/")) return path;
    const origin = this.options.origins[route];
    return origin ? `${origin}${connectionPath(route, url.pathname)}${url.search}` : path;
  }
  nativeEndpoint(path: string, route?: ConnectionRoute) {
    this.expireMode();
    route = this.snapshot.mode === "auto" ? route ?? this.snapshot.active : this.snapshot.mode;
    const source = new URL(path, this.options.pageOrigin);
    if (source.origin !== this.options.pageOrigin || !source.pathname.startsWith("/api/") || source.pathname.startsWith("/api/_entry/")) return path;
    if (isPublicConnectionPath(source.pathname)) return this.endpoint(path, route);
    // Native media/download requests cannot inspect a credential response. Do
    // not send them to an unverified identity while manual preparation runs.
    if (this.snapshot.identity[route] !== "ready") return this.endpoint("/api/connection/unprepared", route);
    const url = new URL(this.endpoint(path, route), this.options.pageOrigin);
    if (!url.pathname.startsWith("/api/_entry/")) return path;
    url.searchParams.set("_sp_session", this.sessionId ?? "none");
    return url.href;
  }
  async writeEndpoint(path: string, signal: AbortSignal, fresh = false) {
    this.expireMode();
    const generation = this.generation;
    const revision = this.routeRevision;
    const choices = this.readRoutes();
    // Only entry verification may be repeated here. The caller starts its
    // upload once it receives the selected endpoint.
    for (const [index, route] of choices.entries()) {
      const token = this.beginAttempt(route);
      try {
        await readAttempt(attempt => this.authorize(route, attempt, fresh), signal, entryVerificationMs);
        this.expireMode();
        if (generation !== this.generation || revision !== this.routeRevision || signal.aborted) throw abortError();
        if (this.snapshot.mode === "auto" && route !== this.snapshot.active) this.update({ active: route });
        return { url: this.nativeEndpoint(path, route), route };
      } catch (error) {
        if (generation !== this.generation || revision !== this.routeRevision || signal.aborted || !routeFailure(error)) throw error;
        this.reportFailure(route);
        if (index + 1 === choices.length) throw error;
      } finally { this.endAttempt(token); }
    }
    throw new Error("connection_unavailable");
  }
  async readEndpoint(path: string, signal: AbortSignal) {
    this.expireMode();
    const url = new URL(path, this.options.pageOrigin);
    if (url.origin !== this.options.pageOrigin || !url.pathname.startsWith("/api/")) return { url: path, route: this.snapshot.active };
    if (this.snapshot.identity[this.snapshot.active] !== "ready") {
      const response = await this.fetch(path, { method: "HEAD", signal });
      if (!response.ok) throw Object.assign(new Error("native_file_unavailable"), { status: response.status });
    }
    const route = this.snapshot.active;
    return { url: this.nativeEndpoint(path, route), route };
  }
  async recoverMedia(route: ConnectionRoute, signal?: AbortSignal, tried: ReadonlySet<ConnectionRoute> = new Set()) {
    this.expireMode();
    if (signal?.aborted) return false;
    this.reportFailure(route);
    const generation = this.generation;
    if (this.snapshot.mode !== "auto") return false;
    const revision = this.routeRevision;
    const available = this.availableAlternatives(route).filter(target => !tried.has(target));
    // If media already failed and every other route is cooling down, verify
    // the one closest to recovery before giving up on the current document.
    const targets = available.length ? available : this.routes.filter(target => target !== route && !tried.has(target))
      .sort((a, b) => this.cooldown[a] - this.cooldown[b]).slice(0, 1);
    for (const target of targets) {
      const token = this.beginAttempt(target);
      try {
        await readAttempt(attempt => this.authorize(target, attempt, true), signal, entryVerificationMs);
        if (generation !== this.generation || revision !== this.routeRevision || signal?.aborted || this.snapshot.mode !== "auto") return false;
        this.update({ active: target });
        return true;
      } catch (error) {
        if (generation !== this.generation || revision !== this.routeRevision || signal?.aborted) return false;
        if (routeFailure(error)) this.reportFailure(target);
      } finally { this.endAttempt(token); }
    }
    return false;
  }
  reportFailure(route: ConnectionRoute) {
    delete this.recentReads[route];
    this.failures[route]++;
    this.cooldown[route] = this.now() + Math.min(120_000, 15_000 * 2 ** Math.min(3, this.failures[route] - 1)) * (0.8 + this.random() * 0.4);
    if (route === "direct") this.recovery = null;
    this.update({ health: { ...this.snapshot.health, [route]: { state: "unreachable", checkedAt: this.now(), latency: null } } });
  }
  reportIdentityConflict(route: ConnectionRoute) {
    this.update({ identity: { ...this.snapshot.identity, [route]: "conflict" } });
  }
  // Only count failures from one completed round. A skipped route, old sample
  // or failed write cannot establish that every route is down.
  private exhausted(failed: Set<ConnectionRoute>) {
    const { mode } = this.snapshot;
    return mode === "auto" ? this.routes.every(route => failed.has(route)) : failed.has(mode);
  }
  private recordConnectivity(routesExhausted: boolean) {
    // A concurrent success supersedes an older round still waiting on a timeout.
    if (!routesExhausted) this.recoveryRevision++;
    if (routesExhausted !== this.snapshot.routesExhausted) this.update({ routesExhausted });
  }
  private reachable(route: ConnectionRoute, elapsed: number) {
    this.failures[route] = 0;
    this.cooldown[route] = 0;
    this.update({ health: { ...this.snapshot.health, [route]: { state: "reachable", checkedAt: this.now(), latency: elapsed } } });
  }
  invalidateIdentity(sessionId: string | null = null) {
    this.generation++;
    this.attemptToken = null;
    this.update({ attempting: null, routesExhausted: false });
    this.sessionId = sessionId;
    this.preparationAbort.abort();
    this.preparationAbort = new AbortController();
    this.preparation = null;
    this.recentReads = {};
    this.update({ preparing: false, identity: { direct: "unknown", backup: "unknown", backup2: "unknown" } });
  }
  acceptIdentity(sessionId: string) {
    if (this.sessionId !== sessionId) this.invalidateIdentity(sessionId);
    this.options.changedIdentity?.(sessionId);
    this.update({ identity: { ...this.snapshot.identity, [this.snapshot.active]: "ready" } });
    void this.prepare(this.snapshot.active);
  }
  private raw = (route: ConnectionRoute, path: string, init?: RequestInit) => this.options.send(this.endpoint(path, route), {
    ...init, credentials: "include", cache: "no-store", redirect: "error",
  });
  private async status(route: ConnectionRoute, signal: AbortSignal) {
    const response = await this.raw(route, "/api/connection/status", { signal });
    if (!response.ok) throw new EntryStatusError(response.status);
    const body: unknown = await response.json();
    if (!body || typeof body !== "object" || !("sessionId" in body) || body.sessionId !== null && typeof body.sessionId !== "string") throw new Error("invalid_entry_status");
    return body.sessionId;
  }
  private async authorize(route: ConnectionRoute, signal: AbortSignal, fresh = false) {
    signal.throwIfAborted();
    if (!fresh && this.snapshot.identity[route] === "ready") return;
    const expected = this.sessionId, started = this.generation;
    const actual = await this.status(route, signal);
    signal.throwIfAborted();
    if (started !== this.generation) throw abortError();
    this.update({ identity: { ...this.snapshot.identity, [route]: actual === expected ? "ready" : actual ? "conflict" : "unprepared" } });
    if (actual !== expected) throw new EntryIdentityConflictError();
  }
  prepare(source: ConnectionRoute) {
    if (!this.sessionId) return Promise.resolve();
    if (this.preparation) return this.preparation;
    const expected = this.sessionId, generation = this.generation;
    const signal = this.preparationAbort.signal;
    this.update({ preparing: true });
    const current = () => { if (generation !== this.generation || signal.aborted) throw abortError(); };
    const post = async (route: ConnectionRoute, path: string, attempt: AbortSignal, body?: unknown) => {
      current();
      const response = await this.raw(route, `/api/connection/${path}`, { method: "POST", signal: attempt,
        headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
      if (!response.ok) throw new Error("entry_preparation_failed");
      const result: unknown = await response.json();
      attempt.throwIfAborted();
      current();
      return result;
    };
    const work = (async () => {
      try {
        for (const target of this.routes.filter(route => route !== source)) {
          current();
          const attempt = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
          try {
            const actual = await this.status(target, attempt);
            attempt.throwIfAborted();
            current();
            if (actual && actual !== expected) {
              this.reportIdentityConflict(target);
              continue;
            }
            if (actual !== expected) {
              const flow = await post(target, "begin", attempt);
              if (!flow || typeof flow !== "object" || !("flow" in flow) || typeof flow.flow !== "string") throw new Error("invalid_exchange");
              const issued = await post(source, "issue", attempt, { flow: flow.flow, sessionId: expected });
              if (!issued || typeof issued !== "object" || !("code" in issued) || typeof issued.code !== "string") throw new Error("invalid_exchange");
              await post(target, "redeem", attempt, { flow: flow.flow, code: issued.code, sessionId: expected });
            }
            if (await this.status(target, attempt) !== expected) throw new EntryIdentityConflictError();
            attempt.throwIfAborted();
            current();
            this.update({ identity: { ...this.snapshot.identity, [source]: "ready", [target]: "ready" } });
          } catch {
            if (generation === this.generation && this.snapshot.identity[target] !== "conflict") this.update({ identity: { ...this.snapshot.identity, [target]: "unprepared" } });
          }
        }
      } catch { /* A new identity or mode superseded this preparation. */ }
      finally {
        if (generation === this.generation) { this.preparation = null; this.update({ preparing: false }); }
      }
    })();
    this.preparation = work;
    return work;
  }
  private async probeRoutes(probe: (route: ConnectionRoute) => Promise<void>) {
    const [direct, ...backups] = this.routes;
    await Promise.all([probe(direct), (async () => {
      for (const backup of backups) await probe(backup);
    })()]);
  }
  // Health samples never authorize, prepare credentials, alter cooldowns or
  // select a route. Business observations are deliberately kept out of this history.
  sample = (signal: AbortSignal): Promise<void> => {
    if (signal.aborted) return Promise.resolve();
    if (this.sampling) return this.samplingSignal?.aborted ? this.sampling.then(() => this.sample(signal)) : this.sampling;
    this.samplingSignal = signal;
    const generation = this.generation;
    const work = this.probeRoutes(async route => {
      const started = this.now();
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
      let state: HealthSample["state"] = "unreachable";
      try {
        const response = await untilAborted(this.raw(route, "/api/health", { signal: deadline }), deadline);
        const body: unknown = response.ok ? await untilAborted(response.json(), deadline) : null;
        if (body && typeof body === "object" && "status" in body && body.status === "ok") state = "reachable";
      } catch { /* A timeout is a failed discrete sample, not a business failure. */ }
      if (signal.aborted || generation !== this.generation) return;
      const sample: HealthSample = { at: this.now(), state, latency: state === "reachable" ? this.now() - started : null };
      this.update({ samples: { ...this.snapshot.samples, [route]: [...this.snapshot.samples[route].slice(-19), sample] } });
    }).finally(() => { if (this.sampling === work) this.sampling = null; });
    this.sampling = work;
    return work;
  };

  check = (): Promise<void> => {
    this.expireMode();
    if (this.probe) {
      const requestedGeneration = this.generation;
      return this.probe.then((): void | Promise<void> => {
        if (requestedGeneration === this.generation && this.probeGeneration !== requestedGeneration) return this.check();
      });
    }
    this.update({ checking: true });
    const generation = this.generation;
    const revision = this.recoveryRevision;
    const failed = new Set<ConnectionRoute>();
    this.probeGeneration = generation;
    this.probe = this.probeRoutes(async route => {
      const start = this.now();
      let healthConfirmed = false;
      try {
        const response = await this.raw(route, "/api/health", { signal: AbortSignal.timeout(3000) });
        if (!response.ok) throw new EntryStatusError(response.status);
        const body: unknown = await response.json();
        if (!body || typeof body !== "object" || !("status" in body) || body.status !== "ok") throw new Error("unhealthy");
        if (generation !== this.generation) return;
        this.reachable(route, this.now() - start);
        healthConfirmed = true;
        if (generation === this.generation) await this.authorize(route, AbortSignal.timeout(2000), true);
      } catch (error) {
        if (generation !== this.generation || error instanceof EntryIdentityConflictError) return;
        if (routeFailure(error)) failed.add(route);
        if (healthConfirmed) this.update({ identity: { ...this.snapshot.identity, [route]: "unprepared" } });
        else this.reportFailure(route);
      }
    }).then(async () => {
      if (generation !== this.generation) return;
      if (revision === this.recoveryRevision) this.recordConnectivity(this.exhausted(failed));
      if (this.snapshot.mode === "auto") {
        const { health, identity } = this.snapshot;
        const usable = (route: ConnectionRoute) => health[route].state === "reachable" && identity[route] === "ready";
        const { active } = this.snapshot;
        const backup = this.availableAlternatives(active).find(route => route !== "direct" && usable(route));
        if (!usable(active) && backup) this.update({ active: backup });
        if (active !== "direct" && !usable("direct")) this.recovery = null;
        else if (active !== "direct" && usable("direct")) {
          // Two foreground confirmations separated by at least 10 seconds.
          if (this.recovery !== null && this.now() - this.recovery >= 10_000) { this.update({ active: "direct" }); this.recovery = null; }
          else if (this.recovery === null) this.recovery = this.now();
        }
      }
      // Authentication preparation is control-plane work, independent of a
      // pinned business route. A missing direct cookie can be prepared from a
      // still-valid backup even when the user has just pinned direct.
      const source = this.routes.find(route => this.snapshot.identity[route] === "ready" && this.snapshot.health[route].state === "reachable");
      if (this.sessionId && source) await this.prepare(source);
    }).finally(() => { this.probe = null; this.update({ checking: false }); });
    return this.probe;
  };

  readRoutes = (route?: ConnectionRoute, fallback = true) => {
    this.expireMode();
    if (this.snapshot.mode !== "auto") return [this.snapshot.mode];
    route ??= this.preferredRoute();
    return fallback ? [route, ...this.availableAlternatives(route)] : [route];
  };

  fetch: typeof fetch = (input, init) => this.request(input, init);

  async write(path: string, init: RequestInit) {
    this.expireMode();
    const signal = init.signal ?? new AbortController().signal;
    const generation = this.generation;
    // Reuse the upload preflight. It may activate the entry it verifies.
    // A state-advancing poll needs one attempt, but can reuse a verified
    // session. Real mutations still require a fresh status check.
    const { route } = await this.writeEndpoint(path, signal, init.method?.toUpperCase() !== "GET");
    this.expireMode();
    if (generation !== this.generation || this.snapshot.active !== route) throw abortError();
    return this.request(path, init, undefined, route);
  }

  // Complete a file read on the selected entry, so a failed stream uses the
  // remaining attempt from the same request rather than starting a new cycle.
  async read<T>(path: string, init: RequestInit | undefined, consume: (response: Response, signal: AbortSignal) => Promise<T>) {
    let complete: { response: Response; body: T } | undefined;
    const response = await this.request(path, init, async (response, signal) => {
      complete = { response, body: await consume(response, signal) };
    });
    return { response, body: complete?.response === response ? complete.body : undefined };
  }

  private async request(input: RequestInfo | URL, init?: RequestInit, consume?: (response: Response, signal: AbortSignal) => Promise<void>, writeRoute?: ConnectionRoute): Promise<Response> {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, this.options.pageOrigin);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const read = method === "GET" || method === "HEAD";
    if (consume && !read) throw new TypeError("connection_read_requires_get_or_head");
    if (url.origin !== this.options.pageOrigin || !url.pathname.startsWith("/api/") || url.pathname.startsWith("/api/_entry/")) {
      const response = await this.options.send(input, init);
      if (consume && response.ok) await consume(response, init?.signal ?? new AbortController().signal);
      return response;
    }
    this.expireMode();
    const admission = method === "POST" && url.pathname === "/api/guest/session";
    const bounded = read || admission;
    const business = isBusinessPath(url.pathname);
    const businessEvidence = business && !isPublicConnectionPath(url.pathname);
    const routedRead = read && business;
    const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : null);
    callerSignal?.throwIfAborted();
    if (admission || method === "DELETE" && url.pathname === "/api/guest/session") {
      this.admissionAbort.abort();
      this.admissionAbort = new AbortController();
      this.guestPreparation = null;
    }
    const admissionSignal = this.admissionAbort.signal;
    const authMutation = url.pathname.startsWith("/api/auth/") && !read;
    if (authMutation) this.invalidateIdentity(this.sessionId);
    const generation = this.generation;
    const entryLifetime = this.preparationAbort.signal;
    const sessionRead = url.pathname === "/api/auth/get-session";
    const activeAtStart = this.snapshot.active;
    if (read && this.snapshot.mode === "auto" && activeAtStart !== "direct" && this.cooldown.direct <= this.now() && this.now() - this.lastForegroundProbe >= 30_000) {
      this.lastForegroundProbe = this.now();
      void this.check();
    }
    // On a new page, inspect that page's own cookie first. A different login on
    // the other host must not silently become this page's local owner.
    const route = sessionRead && !this.sessionId && this.snapshot.mode === "auto"
      ? this.routes.find(route => this.options.origins[route] === this.options.pageOrigin) ?? "direct"
      : this.preferredRoute();
    const choices = writeRoute ? [writeRoute] : this.readRoutes(route, bounded);
    const revision = this.recoveryRevision;
    const failed = new Set<ConnectionRoute>();
    const budget = new AbortController();
    const budgetTimer = bounded ? setTimeout(() => budget.abort(new DOMException("Connection deadline", "TimeoutError")), guestEntryBudgetMs) : undefined;
    // File consumers may report progress, and lifecycle recovery can adopt the
    // page's native session. Both need to finish one attempt before the next.
    const canRace = routedRead && !consume && choices.length > 1 && url.pathname !== "/api/user/lifecycle";
    let missingSessions = 0;
    const tryRoute = async (index: number, raceSignal?: AbortSignal, headersReceived?: () => void) => {
      callerSignal?.throwIfAborted();
      if (bounded) budget.signal.throwIfAborted();
      const chosen = choices[index];
      const attempt = new AbortController();
      const attemptTimer = bounded ? setTimeout(() => attempt.abort(new DOMException("Connection timeout", "TimeoutError")), readAttemptMs) : undefined;
      const signal = bounded ? AbortSignal.any([budget.signal, attempt.signal, ...(callerSignal ? [callerSignal] : []), ...(raceSignal ? [raceSignal] : []), ...(admission ? [admissionSignal, entryLifetime] : [])]) : callerSignal;
      const start = this.now();
      const token = this.beginAttempt(chosen);
      try {
        if (read && index > 0 && this.guestPreparation) await untilAborted(this.guestPreparation, signal!);
        signal?.throwIfAborted();
        if (!this.sessionId && url.pathname === "/api/user/lifecycle" && this.options.origins[chosen] === this.options.pageOrigin) {
          // The product get-session intentionally hides recovery-only users.
          // Inspect this page's own native credential for the lifecycle screen;
          // this never accepts a local workspace owner or bypasses permission.
          const credential = await this.status(chosen, signal ?? AbortSignal.timeout(2000));
          if (generation !== this.generation) throw abortError();
          if (credential) this.sessionId = credential;
        }
        if (chosen !== this.snapshot.active || this.snapshot.identity[chosen] !== "ready") {
          if (!isPublicConnectionPath(url.pathname) && (this.sessionId || chosen !== "direct")) await this.authorize(chosen, signal ?? AbortSignal.timeout(entryVerificationMs));
        }
        if (generation !== this.generation) throw abortError();
        const endpoint = this.endpoint(`${url.pathname}${url.search}`, chosen);
        // Admission has a small JSON payload, so recreate it as text rather
        // than forwarding a consumed Request stream when trying the fallback.
        const source = input instanceof Request ? admission
          ? new Request(endpoint, { method, headers: input.headers, body: await untilAborted(input.clone().text(), signal!) })
          : new Request(endpoint, input) : endpoint;
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        if (isPublicConnectionPath(url.pathname)) headers.delete("X-Same-Page-Session");
        else headers.set("X-Same-Page-Session", this.sessionId ?? "none");
        const credentials = init?.credentials ?? (input instanceof Request ? input.credentials : undefined);
        const sending = this.options.send(source, { ...init, headers, credentials: credentials === "omit" ? "omit" : "include", redirect: "error", ...(signal ? { signal } : {}) });
        let response = await (admission || raceSignal ? untilAborted(sending, signal!) : sending);
        if (admission && response.ok) response = await completeGuestAdmission(response, signal!);
        // Reads bound connection setup, not an entire 20 MB file transfer.
        // Stateless admission also bounds its small, validated JSON body.
        clearTimeout(attemptTimer);
        if (bounded && generation !== this.generation) throw abortError();
        if (bounded) signal!.throwIfAborted();
        headersReceived?.();
        const json = method === "GET" && routedRead && !response.headers.has("Content-Disposition") &&
          /^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "");
        if (response.ok && (consume || json)) {
          // Receiving headers ends the setup deadline. An active body gets
          // an idle deadline, and a fallback still has its own setup deadline.
          clearTimeout(budgetTimer);
          const bodySignal = AbortSignal.any([signal!, entryLifetime]);
          try {
            if (consume) await untilAborted(consume(response, bodySignal), bodySignal);
            // Leave the original response, including its headers and status,
            // for existing callers. Only transport failures here can switch entries.
            else await readBodyChunks(response.clone(), bodySignal, readAttemptMs, () => {});
          } catch (error) {
            if (routeFailure(error)) attempt.abort(error);
            void response.body?.cancel().catch(() => {});
            throw error;
          }
          if (generation !== this.generation) throw abortError();
          bodySignal.throwIfAborted();
        }
        // A failed business write can inform the route used to check its
        // receipt. Only reads may switch entries and repeat the request.
        if (business && gatewayFailure(response.status)) {
          failed.add(chosen);
          this.reportFailure(chosen);
          return response;
        }
        // Any HTTP response is proof of a route, including permission errors.
        // Other shared-backend errors do not justify replaying an operation.
        this.reachable(chosen, this.now() - start);
        if (generation === this.generation && businessEvidence) this.recordConnectivity(false);
        if (response.headers.get("X-Same-Page-Entry-Conflict") === "1") this.reportIdentityConflict(chosen);
        if (sessionRead && response.ok) {
          const body: unknown = await response.clone().json();
          if (generation !== this.generation) throw abortError();
          const id = body && typeof body === "object" && "session" in body && body.session && typeof body.session === "object" && "id" in body.session && typeof body.session.id === "string" ? body.session.id : null;
          if (this.sessionId && id && id !== this.sessionId) throw new EntryIdentityConflictError();
          if (!this.sessionId && index > 0 && id) throw new EntryIdentityConflictError();
          if (!id && this.sessionId) {
            const credential = await this.status(chosen, signal ?? AbortSignal.timeout(2000));
            if (generation !== this.generation) throw abortError();
            if (credential === this.sessionId) {
              this.recordConnectivity(false);
              this.update({ identity: { ...this.snapshot.identity, [chosen]: "ready" } });
              if (this.snapshot.mode === "auto" && this.snapshot.active === activeAtStart) this.update({ active: chosen });
              return response;
            }
          }
          // A missing cookie on one entry is not proof that the common session
          // was revoked. Recover only the previously accepted exact session.
          if (!id) missingSessions++;
          if (!id && this.sessionId && index + 1 < choices.length) return;
          if (!id && this.sessionId && missingSessions < this.routes.length) {
            this.update({ identity: { ...this.snapshot.identity, [chosen]: "unprepared" } });
            return Response.json({ error: "entry_session_unprepared" }, { status: 503 });
          }
          if (!id && this.sessionId && missingSessions === this.routes.length) { this.invalidateIdentity(); this.options.changedIdentity?.(null); }
          if (id === this.sessionId && id) {
            this.recordConnectivity(false);
            this.update({ identity: { ...this.snapshot.identity, [chosen]: "ready" } });
          }
          // Checking the page's own cookie does not undo guest admission
          // through another route on the previous document.
          if (!id && index === 0 && this.snapshot.active === this.options.initialRoute) return response;
          // LocalIdentityObserver prepares credentials only after the existing
          // logout fence has accepted the session and its workspace ownership.
        }
        if (!canRace && generation === this.generation && this.snapshot.mode === "auto" && this.snapshot.active === activeAtStart && chosen !== activeAtStart) this.update({ active: chosen });
        if (authMutation && generation === this.generation && response.ok && /\/(sign-out|sign-in\/(?:email|social)|registration\/complete)$/.test(url.pathname)) {
          this.invalidateIdentity(); this.options.changedIdentity?.(null);
          if (/\/(?:sign-in\/email|registration\/complete)$/.test(url.pathname)) {
            const establishedGeneration = this.generation;
            const credential = await this.status(chosen, AbortSignal.timeout(2000)).catch(() => null);
            if (credential && establishedGeneration === this.generation) {
              this.sessionId = credential;
              this.update({ identity: { ...this.snapshot.identity, [chosen]: "ready" } });
            }
          }
        }
        // This endpoint issues only a stateless guest cookie. It neither joins
        // a membership nor creates business data, so preparing both entries is
        // safe. Never generalize this exception to arbitrary POSTs.
        if (generation === this.generation && admission && response.ok) {
          const body = init?.body ?? (input instanceof Request ? await untilAborted(input.clone().text(), signal!) : undefined);
          signal!.throwIfAborted();
          if (this.sessionId) {
            // Explicit, validated guest admission may leave an expired login;
            // it must not make guest files carry that obsolete session guard.
            const actual = await untilAborted(this.status(chosen, AbortSignal.any([signal!, AbortSignal.timeout(2000)])), signal!).catch(() => undefined);
            signal!.throwIfAborted();
            if (generation !== this.generation) return response;
            if (actual === null) { this.invalidateIdentity(); this.options.changedIdentity?.(null); }
          }
          this.update({ identity: { ...this.snapshot.identity, [chosen]: "ready" } });
          // Prepare other usable entries after admission, without retrying a
          // route that just failed. Each guest cookie is host-specific.
          const targets = this.snapshot.mode === "auto" ? this.availableAlternatives(chosen) : [];
          if (targets.length) {
            const signal = AbortSignal.any([admissionSignal, this.preparationAbort.signal, AbortSignal.timeout(3000)]);
            const preparation = Promise.all(targets.map(target =>
              this.raw(target, url.pathname, { ...init, body, headers, signal }).catch(() => undefined),
            )).then(() => undefined);
            this.guestPreparation = preparation;
            void preparation.finally(() => { if (this.guestPreparation === preparation) this.guestPreparation = null; });
          }
        }
        if (url.pathname === "/api/guest/session" && method === "DELETE" && response.ok &&
          !callerSignal?.aborted && !admissionSignal.aborted && generation === this.generation) {
          const signal = AbortSignal.any([admissionSignal, entryLifetime, ...(callerSignal ? [callerSignal] : []), AbortSignal.timeout(3000)]);
          await Promise.all(this.routes.filter(route => route !== chosen).map(route =>
            this.raw(route, url.pathname, { method: "DELETE", signal }).catch(() => undefined),
          ));
        }
        return response;
      } catch (error) {
        if (callerSignal?.aborted || raceSignal?.aborted || generation !== this.generation || error instanceof EntryIdentityConflictError || error instanceof DOMException && error.name === "AbortError" && !signal?.aborted) throw error;
        const ownTimeout = attempt.signal.aborted || budget.signal.aborted;
        if (!ownTimeout && !routeFailure(error)) throw error;
        failed.add(chosen);
        this.reportFailure(chosen);
        // Some browsers reject fetch with AbortError even when our deadline supplies a reason.
        throw ownTimeout && signal ? signal.reason : error;
      } finally {
        this.endAttempt(token);
        clearTimeout(attemptTimer);
      }
    };
    try {
      if (canRace) {
        // Only the sequential session lookup can complete without a response.
        const run = async (index: number, signal: AbortSignal, headersReceived?: () => void) =>
          ({ response: (await tryRoute(index, signal, headersReceived))!, route: choices[index] });
        const { response, route } = await readWithBackup(
          choices.map((_, index) => (signal, headersReceived) => run(index, signal, headersReceived)),
          AbortSignal.any([entryLifetime, budget.signal, ...(callerSignal ? [callerSignal] : [])]),
          (result, fromBackup) => result.status === "rejected"
            ? fromBackup || routeFailure(result.reason)
            : gatewayFailure(result.value.response.status) || fromBackup && !result.value.response.ok,
        );
        if (response.ok) this.recentReads[route] = this.now();
        if (!gatewayFailure(response.status) && generation === this.generation && this.snapshot.active === activeAtStart && route !== activeAtStart) {
          this.update({ active: route });
        }
        return response;
      }

      for (const [index] of choices.entries()) {
        try {
          const response = await tryRoute(index);
          if (!response) continue;
          if (routedRead && response.ok) this.recentReads[choices[index]] = this.now();
          if (!routedRead || index + 1 === choices.length || !gatewayFailure(response.status)) return response;
          void response.body?.cancel().catch(() => {});
        } catch (error) {
          if (callerSignal?.aborted || generation !== this.generation || budget.signal.aborted || index + 1 === choices.length || !routeFailure(error)) throw error;
        }
      }
      throw new Error("connection_unavailable");
    } finally {
      clearTimeout(budgetTimer);
      if (read && (businessEvidence || sessionRead) && !callerSignal?.aborted && generation === this.generation &&
        revision === this.recoveryRevision && this.exhausted(failed)) this.recordConnectivity(true);
    }
  }
}
