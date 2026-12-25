import { appLaunchPath } from "../pwa-navigation";

// A route is only a candidate. Editors, operations and interaction veto reloads.
const tasks = new Set<symbol>();
let lastInteraction = Date.now();
let pathname = "/";

export function holdUpdate() {
  const key = Symbol();
  tasks.add(key);
  return () => { tasks.delete(key); };
}
export function noteUpdateInteraction() { lastInteraction = Date.now(); }
export function setUpdateRoute(path: string) { pathname = path; noteUpdateInteraction(); }
function operationBlocker(assetOnly = false) {
  // Opt in browsing surfaces only. A workspace link does not imply that its
  // destination (reader, practice, recorder, management, etc.) can reload.
  const candidate = pathname === "/" || pathname === appLaunchPath || pathname === "/about" || pathname === "/appearance"
    || /^(?:\/choirs\/[^/]+)?\/(?:drives|mine|mine\/product|tools|tools\/music-glossary)$/.test(pathname)
    || /^\/choirs\/[^/]+(?:\/materials(?:\/[^/]+)?)?$/.test(pathname);
  // An idle install guide using the asset router can approve the first full
  // shell in another window, even if the release changed since icon creation.
  if (!candidate && !(assetOnly && /^\/install\/?$/.test(pathname))) return "updateSafety.leaveEditor";
  if (tasks.size) return "updateSafety.finishing";
  if (document.querySelector('[role="dialog"], [role="menu"], [data-update-busy]')) return "updateSafety.closeDialog";
  if (document.activeElement instanceof HTMLElement && document.activeElement.matches('input, textarea, select, [contenteditable="true"]')) return "updateSafety.finishTyping";
  return null;
}
export function pageReloadBlocker() {
  return document.visibilityState !== 'visible' ? "updateSafety.foreground" : operationBlocker();
}
export function canAcceptUpdate(requested = false, assetOnly = false) {
  return !operationBlocker(assetOnly) && navigator.onLine && (requested || (Date.now() - lastInteraction >= 1000 && !document.querySelector("details[open]")));
}

export function canApplyUpdate(requested = false) {
  return document.visibilityState === "visible" && canAcceptUpdate(requested);
}
