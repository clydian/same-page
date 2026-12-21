import { holdUpdate } from "../updates/update-safety";
import { RouterProvider as AriaRouterProvider } from "react-aria-components";
import { useContext, useEffect, useLayoutEffect, useRef, useState, useCallback, type ReactNode } from "react";
import { UNSAFE_DataRouterContext, useBlocker, useLocation, useNavigate, useNavigationType, useHref, type Location } from "react-router-dom";
import { useMessages } from "../../i18n";

import { DriveHistory } from "./drive-history";
import { Context, type Exit, type RootOptions } from "./navigation-context";

type HistoryTarget = { key: string; delta: number };

// Download links in Aria menus address the API outside the App router.
function useMenuHref(href: string) {
  const route = useHref(href);
  return href.startsWith("/api/") || /^https?:\/\//.test(href) ? href : route;
}

export function NavigationProvider({ children }: { children: ReactNode }) {
  const t = useMessages("common");
  const entries = useRef<Exit[]>([]);
  const [returnState] = useState(() => new Map<string, unknown>());
  const [formsOnly, setFormsOnly] = useState(false);
  const [activeCount, update] = useState(0);
  const [message, setMessage] = useState<"navigationSaveFailed" | "navigationExitFailed" | null>(null);
  const retryAction = useRef<(() => void) | null>(null);
  const setRetry = useCallback((retry: (() => void) | null) => { retryAction.current = retry; }, []);
  const running = useRef<Promise<boolean> | null>(null);
  const location = useLocation();
  const type = useNavigationType();
  const navigate = useNavigate();
  const [history] = useState(() => new DriveHistory(["reload", "back_forward"].includes((performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined)?.type ?? "") ? { key: location.key, path: location.pathname } : undefined));
  const obsoleteDrive = history.obsolete(location.key, location.pathname, type);
  const latestIntent = useRef(0);
  const checkpointOriginal = useRef<string | null>(null);
  const pendingReplace = useRef<{ key: string; path: string; state?: unknown } | null>(null);
  const replaceAt = ({ key, delta }: HistoryTarget, path: string, state?: unknown) => {
    const alreadyMoving = pendingReplace.current?.key === key;
    pendingReplace.current = { key, path, state };
    if (!alreadyMoving) void navigate(delta);
  };
  const dataRouter = useContext(UNSAFE_DataRouterContext);
  const completeReplacement = useCallback((target: Location) => {
    const replacement = pendingReplace.current;
    if (replacement?.key !== target.key) return false;
    pendingReplace.current = null;
    if (checkpointOriginal.current === target.key) checkpointOriginal.current = null;
    history.observe(target.key, target.pathname + target.search + target.hash, "POP");
    queueMicrotask(() => { void navigate(replacement.path, { replace: true, state: replacement.state }); });
    return true;
  }, [history, navigate]);
  // A return to the original entry can leave React on the same rendered
  // location. Complete the move when the router observes the browser POP.
  useLayoutEffect(() => dataRouter?.router.subscribe(state => {
    if (state.historyAction === "POP") completeReplacement(state.location);
  }), [dataRouter, completeReplacement]);
  // A deep link has no same-document back entry. Give its first local exit
  // layer one temporary checkpoint; an unguarded back skips the duplicate.
  useEffect(() => {
    if (!dataRouter || !activeCount || window.history.state?.idx !== 0 || location.state?.exitCheckpoint) return;
    checkpointOriginal.current = location.key;
    void navigate(location.pathname + location.search + location.hash, { state: { ...location.state, exitCheckpoint: location.key } });
  }, [activeCount, dataRouter, location, navigate]);
  useLayoutEffect(() => {
    if (location.state?.exitCheckpoint) checkpointOriginal.current = location.state.exitCheckpoint;
    if (type !== "POP") return;
    if (!dataRouter && completeReplacement(location)) return;
    pendingReplace.current = null;
    if (location.key === checkpointOriginal.current) {
      checkpointOriginal.current = null;
      void navigate(-1);
    }
  }, [dataRouter, completeReplacement, location, navigate, type]);
  const exitCheckpoint = location.state?.exitCheckpoint;
  useLayoutEffect(() => {
    // Opening the exit layer preserves the current visit and its active intent.
    if (type !== "PUSH" || !exitCheckpoint) latestIntent.current++;
    if (obsoleteDrive) {
      const delta = history.skip(location.key);
      if (delta !== null) void navigate(delta);
      else void navigate("/drives", { replace: true });
      return;
    }
    history.observe(location.key, location.pathname + location.search + location.hash, type);
  }, [history, obsoleteDrive, location.key, location.pathname, location.search, location.hash, navigate, type, exitCheckpoint]);
  const register = useCallback((exit: Exit) => {
    const releaseUpdate = holdUpdate();
    entries.current.push(exit); update(entries.current.length); setFormsOnly(entries.current.every(item => item.kind === "form"));
    return () => { releaseUpdate(); entries.current = entries.current.filter(item => item !== exit); update(entries.current.length); setFormsOnly(entries.current.length > 0 && entries.current.every(item => item.kind === "form")); };
  }, []);
  const consume = (all: boolean): Promise<boolean> => {
    if (running.current) return running.current;
    const releaseUpdate = holdUpdate();
    running.current = Promise.resolve().then(async () => {
    retryAction.current = null;
    setMessage(null);
    try {
      const ordered = [...entries.current].reverse().sort((a, b) => Number(b.kind === "overlay") - Number(a.kind === "overlay"));
      for (const entry of ordered) {
        const result = await entry.leave(all);
        if (result === "cancelled") return false;
        if (!result) { setMessage("navigationSaveFailed"); return false; }
        if (!all) break;
      }
      return true;
    } catch { setMessage("navigationExitFailed"); return false; }
    }).finally(() => { running.current = null; releaseUpdate(); });
    return running.current;
  };
  const leaveRoute = (fallback: string, destination?: "parent", state?: unknown) => {
    if (destination === "parent") {
      const parent = history.parent(fallback);
      if (parent) { void navigate(parent.delta); return; }
    }
    if (location.state?.exitCheckpoint) { replaceAt({ key: location.state.exitCheckpoint, delta: -1 }, fallback, state); return; }
    if (!destination && (history.index > 0 || (window.history.state?.idx ?? 0) > 0)) void navigate(-1);
    else void navigate(fallback, { replace: true, state });
  };
  const back = (fallback: string, destination?: "parent", state?: unknown) => {
    if (!entries.current.length) { leaveRoute(fallback, destination, state); return; }
    if (entries.current.every(entry => entry.kind === "form")) {
      void consume(true).then(ok => { if (ok) leaveRoute(fallback, destination, state); });
    } else void consume(false);
  };
  const afterEditing = (action: () => void) => {
    const intent = ++latestIntent.current;
    void consume(true).then(ok => { if (ok && intent === latestIntent.current) action(); });
  };
  const replaceRoot = (path: string, { parent, state }: RootOptions = {}) => {
    // A tab visit and its temporary exit layer share the same root entry.
    const checkpoint = (dataRouter?.router.state.location ?? location).state?.exitCheckpoint;
    const target = (parent ? history.parent(parent, true) : null) ?? (checkpoint ? { key: checkpoint, delta: -1 } : null);
    if (!target) void navigate(path, { replace: true, state });
    else if (entries.current.length) afterEditing(() => replaceAt(target, path, state));
    else replaceAt(target, path, state);
  };
  return <AriaRouterProvider navigate={(to, options) => { void navigate(to, options); }} useHref={useMenuHref}><Context value={{ register, back, afterEditing, returnState, replaceRoot }}>
    {dataRouter && <HistoryExit routeExit={formsOnly} active={activeCount > 0} consume={consume} setRetry={setRetry}
      isReplacementTarget={key => pendingReplace.current?.key === key} />}
    {!obsoleteDrive && children}
    {message && <aside className="navigation-error" role="alert">{t(message)}<button onClick={() => { if (retryAction.current) retryAction.current(); else void consume(false); }}>{t("retry")}</button></aside>}
  </Context></AriaRouterProvider>;
}

function HistoryExit({ active, consume, setRetry, routeExit, isReplacementTarget }: {
  routeExit: boolean; active: boolean; consume(all: boolean): Promise<boolean>; setRetry(retry: (() => void) | null): void;
  isReplacementTarget(key: string): boolean;
}) {
  const navigate = useNavigate();
  const action = useRef<"POP" | "PUSH" | "REPLACE">("POP");
  const blocker = useBlocker(({ historyAction, currentLocation, nextLocation }) => {
    if (historyAction === "PUSH" && nextLocation.state?.exitCheckpoint === currentLocation.key && nextLocation.pathname === currentLocation.pathname && nextLocation.search === currentLocation.search && nextLocation.hash === currentLocation.hash) return false;
    if (historyAction === "POP" && isReplacementTarget(nextLocation.key)) return false;
    action.current = historyAction;
    return active;
  });
  const processing = useRef(false);
  const latest = useRef(blocker);
  useLayoutEffect(() => { latest.current = blocker; });
  const handled = useRef<typeof blocker | null>(null);
  useEffect(() => {
    if (blocker.state !== "blocked" || processing.current || handled.current === blocker) return;
    handled.current = blocker;
    processing.current = true;
    const internal = action.current !== "POP" || routeExit;
    // Reset a history gesture immediately: it consumes a local level, never a route.
    if (!internal) blocker.reset();
    void consume(internal).then(ok => {
      if (internal && latest.current.state === "blocked") {
        const pending = latest.current;
        if (ok && internal) pending.proceed();
        else {
          const replace = action.current === "REPLACE";
          pending.reset();
          if (!ok) setRetry(() => { void navigate(pending.location, { replace, state: pending.location.state }); });
        }
      }
    }).finally(() => { processing.current = false; });
  }, [blocker, consume, navigate, setRetry, routeExit]);
  return null;
}

