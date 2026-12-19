import { ConnectionController, type ManualConnection } from "./controller";
import { isConnectionRoute, type ConnectionMode } from "../../shared/connection";

import { configuredAssetReader, connectionOrigins, connectionsEnabledFor } from "../../shared/public-asset-fetch";
const { direct: primary, backup } = connectionOrigins;
export const connectionWebsites = { direct: primary, backup };
export const connectionsEnabled = typeof location !== "undefined" && connectionsEnabledFor(location.origin);
const modeKey = "same-page.connection-mode.v2", sessionKey = "same-page.connection-session.v1";
const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string | null) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* Preferences cannot prevent access. */ } };
function readMode(value: string | null): ManualConnection | null {
  if (!value) return null;
  try {
    const stored: unknown = JSON.parse(value);
    if (stored && typeof stored === "object" && "route" in stored && typeof stored.route === "string" && isConnectionRoute(stored.route) &&
      "expiresAt" in stored && typeof stored.expiresAt === "number") return { route: stored.route, expiresAt: stored.expiresAt };
  } catch { /* An invalid preference uses automatic routing. */ }
  return null;
}
// Carry only the working route across the join document boundary. Consume
// it once, without changing manual preferences or carrying any credentials.
function takeJoinRoute() {
  if (!connectionsEnabled || typeof window === "undefined") return;
  try {
    if (!history.state?.joinRoute) return;
    const { joinRoute, ...state } = history.state;
    history.replaceState(state, "");
    return isConnectionRoute(joinRoute) ? joinRoute : undefined;
  } catch { return undefined; }
}
export function reloadAfterJoin() {
  const { active, mode } = connections.getSnapshot();
  if (connectionsEnabled && mode === "auto" && active !== "direct") {
    try { history.replaceState({ ...history.state, joinRoute: active }, ""); }
    catch { /* A route hint must never prevent the document change. */ }
  }
  location.reload();
}
export const connections = new ConnectionController({
  initialRoute: takeJoinRoute(),
  origins: connectionOrigins, pageOrigin: typeof location !== "undefined" ? location.origin : primary,
  send: (...args) => globalThis.fetch(...args), sessionId: connectionsEnabled ? read(sessionKey) : null,
  changedIdentity: id => write(sessionKey, id),
  changedMode: selection => write(modeKey, selection ? JSON.stringify(selection) : null),
});
export function setConnectionMode(mode: ConnectionMode) { connections.setMode(mode); }
if (connectionsEnabled) {
  connections.restoreMode(readMode(read(modeKey)));
  window.addEventListener("offline", connections.noteBrowserOffline);
  window.addEventListener("pageshow", connections.expireMode);
  document.addEventListener("visibilitychange", connections.expireMode);
  window.addEventListener("storage", event => {
    if (event.key === sessionKey) connections.invalidateIdentity(event.newValue);
    if (event.key === modeKey || event.key === null) connections.restoreMode(readMode(read(modeKey)));
  });
}
export const connectionFetch: typeof fetch = (...args) => connectionsEnabled ? connections.fetch(...args) : globalThis.fetch(...args);
export const connectionWrite = (path: string, init: RequestInit) =>
  connectionsEnabled ? connections.write(path, init) : globalThis.fetch(path, init);
export async function connectionRead<T>(path: string, init: RequestInit | undefined, consume: (response: Response, signal: AbortSignal) => Promise<T>) {
  if (connectionsEnabled) return connections.read(path, init, consume);
  const response = await connectionFetch(path, init);
  const signal = init?.signal ?? new AbortController().signal;
  return { response, body: response.ok ? await consume(response, signal) : undefined };
}
export const connectionUrl = (path: string) => connectionsEnabled ? connections.nativeEndpoint(path) : path;

export const readPublicAsset = configuredAssetReader(typeof location !== "undefined" ? location.origin : primary, () => connections.readRoutes());
