import type { ConnectionRoute } from "../../shared/connection";
import { connections, connectionsEnabled } from "../connection/connection";
import { LocalWorkspaceOwnerChangedError, type LocalWorkspace } from "../platform/local-workspace";
import { ReaderSyncError, syncReader } from "./sync-reader";

// Single foreground reader. WebSocket traffic never carries notes or writes.
// Keep at most one active pull and one trailing intent, including across reconnects.
export function watchNotes(workspace: LocalWorkspace, sessionId: string, confirmIdentity: () => Promise<unknown>) {
  const path = `/api/choirs/${encodeURIComponent(workspace.choirId)}/scores/${encodeURIComponent(workspace.scoreId)}/annotations/live?session=${encodeURIComponent(sessionId)}`;
  const attempted = new Set<ConnectionRoute>();
  let currentRoute: ConnectionRoute | undefined;
  let socket: WebSocket | undefined;
  let lifetime: AbortController | undefined;
  let retry: number | undefined, timeout: number | undefined, heartbeat: number | undefined;
  let pullTimer: number | undefined, reconcile: number | undefined;
  let reading = false, dirty = false, failures = 0, readFailures = 0;

  function invalidate(delay = 350) {
    dirty = true;
    if (!lifetime || reading || pullTimer !== undefined) return;
    pullTimer = window.setTimeout(async () => {
      pullTimer = undefined;
      if (!lifetime) return;
      const { signal } = lifetime;
      dirty = false;
      reading = true;
      try {
        await syncReader(workspace, { signal, push: false, fresh: true, passive: true });
        readFailures = 0;
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof LocalWorkspaceOwnerChangedError) {
          // Retire the entire watcher, including pending reconnects and page
          // listeners. Only a newly authenticated workspace can subscribe again.
          stop();
          await confirmIdentity().catch(() => undefined);
          return;
        }
        if (!(error instanceof ReaderSyncError) || error.state === "service-unavailable") {
          dirty = true;
          readFailures++;
        }
      } finally {
        reading = false;
        if (dirty) invalidate(readFailures ? Math.min(120_000, 1000 * 2 ** readFailures) : 350);
      }
    }, delay);
  }

  function disconnect() {
    window.clearTimeout(retry);
    window.clearTimeout(timeout);
    window.clearInterval(heartbeat);
    const previous = socket;
    socket = undefined;
    previous?.close();
  }

  function reconnect() {
    disconnect();
    const backoff = Math.min(300_000, 1000 * 2 ** failures++);
    retry = window.setTimeout(connect, backoff * (0.8 + Math.random() * 0.4));
  }

  function connect() {
    if (!lifetime) return;
    const routes = connectionsEnabled ? connections.readRoutes().filter(route => connections.getSnapshot().identity[route] === "ready") : [];
    if (connectionsEnabled && !routes.length) { reconnect(); return; }
    // readRoutes may reshuffle equally healthy backups on each call.
    if (routes.every(route => attempted.has(route))) attempted.clear();
    currentRoute = routes.find(route => !attempted.has(route));
    if (currentRoute) attempted.add(currentRoute);
    const endpoint = currentRoute ? connections.nativeEndpoint(path, currentRoute) : path;
    const url = new URL(endpoint, location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    try {
      const ws = socket = new WebSocket(url);
      timeout = window.setTimeout(reconnect, 12_000);
      ws.onclose = () => { if (ws === socket) reconnect(); };
      ws.onopen = () => {
        if (ws !== socket) return;
        window.clearTimeout(timeout);
        // Close the subscription/initial read gap even if another read is in flight.
        invalidate();
        heartbeat = window.setInterval(() => {
          if (ws !== socket) return;
          if (ws.readyState !== WebSocket.OPEN) { reconnect(); return; }
          ws.send("ping");
          timeout = window.setTimeout(reconnect, 20_000);
        }, 120_000);
      };
      ws.onmessage = event => {
        if (ws !== socket) return;
        if (event.data === "pong") { window.clearTimeout(timeout); failures = 0; attempted.clear(); }
        if (event.data === "changed") invalidate();
      };
    } catch { reconnect(); }
  }

  function pause() {
    lifetime?.abort();
    lifetime = undefined;
    disconnect();
    window.clearTimeout(pullTimer);
    pullTimer = undefined;
    window.clearInterval(reconcile);
  }

  function resume() {
    if (document.hidden || !navigator.onLine) { pause(); return; }
    if (lifetime) return;
    lifetime = new AbortController();
    failures = readFailures = 0;
    attempted.clear();
    connect();
    // Bound missed commits even if every proxy blocks upgrades or a publish
    // fails after commit. Only the existing incremental checkpoint is read.
    reconcile = window.setInterval(() => invalidate(), 30 * 60_000);
  }

  const unsubscribe = connectionsEnabled ? connections.subscribe(() => {
    if (!lifetime || !socket || !currentRoute) return;
    const { mode, identity } = connections.getSnapshot();
    if (identity[currentRoute] !== "ready" || (mode !== "auto" && mode !== currentRoute)) reconnect();
  }) : undefined;
  window.addEventListener("pagehide", pause);
  window.addEventListener("pageshow", resume);
  document.addEventListener("visibilitychange", resume);
  resume();
  return stop;

  function stop() {
    unsubscribe?.();
    window.removeEventListener("pagehide", pause);
    window.removeEventListener("pageshow", resume);
    document.removeEventListener("visibilitychange", resume);
    pause();
  }
}
