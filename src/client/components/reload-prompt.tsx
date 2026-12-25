import { useMessages } from "../../i18n";
import { ReleaseChannelMonitor } from "../updates/release-channel-picker";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { TemporaryFeedback } from "./feedback-toast";
import { useFeedbackMessage } from "./use-feedback-message";
import { useLocation, useMatch } from "react-router-dom";

import { canAcceptUpdate, canApplyUpdate, noteUpdateInteraction, setUpdateRoute } from "../updates/update-safety";
import { buildId, buildVersion } from "../../shared/build";
import { UpdateCheckSchedule } from "../updates/update-check-schedule";
import { UpdateController } from "../updates/update-controller";
import { ShellRecovery } from "../updates/shell-recovery";
import { isAssetBootstrap, watchControllerChanges } from "../updates/worker-request";
import { rememberUpdateFailure } from "../updates/update-diagnostics";
import { UpdateNotice } from "../updates/update-notice";
// Evaluate promptly after the one-second idle threshold.
const updateTickMs = 250;

const updateReloadKey = "same-page:update-reload";

function UpdateFeedback() {
  const t = useMessages("system");
  const common = useMessages("common");
  const feedback = useFeedbackMessage();
  const { setMessage } = feedback;
  useEffect(() => {
    try {
      const marker = sessionStorage.getItem(updateReloadKey);
      if (!marker) return;
      sessionStorage.removeItem(updateReloadKey);
      // Match the next reload, even if its resources took a long time to load.
      const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      const [previous, timestamp] = marker.split(":");
      const delay = performance.timeOrigin - Number(timestamp);
      if (navigation?.type === "reload" && delay >= -1 && delay < 10000 &&
          /^[a-f0-9]{7,40}$/.test(previous) && previous !== buildId && buildId !== "development") {
        setMessage(t("reloadPrompt.updated", { version: buildVersion }), { duration: 5000 });
      }
    } catch { /* Feedback is optional when session storage is unavailable. */ }
  }, [setMessage, t]);
  return <TemporaryFeedback feedback={feedback} closeLabel={common("closeFeedback")} />;
}

export function ReloadPrompt() {
  const [attempt, setAttempt] = useState(0);
  const [schedule] = useState(() => new UpdateCheckSchedule());
  const retryRegistration = useCallback(() => setAttempt(value => value + 1), []);
  const requested = useRef(false);
  const { reload, checkShell } = usePageRecovery(requested);
  return <>
    <UpdateFeedback />
    <RegisteredReloadPrompt requested={requested} key={attempt} reload={reload} checkShell={checkShell} retryRegistration={retryRegistration} schedule={schedule} />
    <UpdateNotice />
  </>;
}

function RegisteredReloadPrompt({ requested, reload, checkShell, retryRegistration, schedule }: {
  requested: React.RefObject<boolean>; reload(): void; checkShell(): void; retryRegistration(): void; schedule: UpdateCheckSchedule;
}) {
  const { pathname } = useLocation();
  const [registration, setRegistration] = useState<ServiceWorkerRegistration>();
  // The install guide only needs the manifest and the existing asset router.
  // Entering the App starts offline preparation, including via client navigation.
  const deferOffline = Boolean(useMatch("/install")) && !registration;
  const pending = useRef(false);
  const [registrationError, setRegistrationError] = useState(false);
  const reloadWhenSafe = useCallback((manual = false) => {
    if (!pending.current || !canApplyUpdate(manual)) return;
    pending.current = false;
    reload();
  }, [reload]);
  const onNeedReload = useCallback(() => {
    pending.current = true;
    // Activation may come from another window. Recheck after the worker's probe.
    reloadWhenSafe(requested.current);
  }, [reloadWhenSafe, requested]);
  const onRegisteredSW = useCallback((_url: string, value?: ServiceWorkerRegistration) => setRegistration(value), []);
  useEffect(() => {
    if (deferOffline || !("serviceWorker" in navigator)) return;
    let disposed = false;
    navigator.serviceWorker.register("/app/sw.js", { scope: "/app/", updateViaCache: "none" })
      .then(value => { if (!disposed) onRegisteredSW("/app/sw.js", value); })
      .catch(() => { if (!disposed) setRegistrationError(true); });
    return () => { disposed = true; };
  }, [deferOffline, onRegisteredSW]);
  useLayoutEffect(() => setUpdateRoute(pathname), [pathname]);
  useEffect(() => watchControllerChanges(onNeedReload), [onNeedReload]);
  useEffect(() => {
    if (deferOffline) return;
    const controller = new UpdateController(registration, registrationError, retryRegistration, value => { requested.current = value; }, schedule, checkShell);
    controller.start();
    const visible = () => { if (document.visibilityState === "visible") { noteUpdateInteraction(); controller.foregroundCheck(); } };
    const idle = setInterval(controller.tick, updateTickMs);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", controller.foregroundCheck);
    window.addEventListener("same-page-check-update", controller.check);
    window.addEventListener("same-page-apply-update", controller.apply);
    return () => {
      controller.dispose(); clearInterval(idle);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", controller.foregroundCheck);
      window.removeEventListener("same-page-check-update", controller.check);
      window.removeEventListener("same-page-apply-update", controller.apply);
    };
  }, [deferOffline, registration, registrationError, retryRegistration, schedule, checkShell, requested]);
  useEffect(() => {
    const events = ["pointerdown", "pointerup", "keydown", "input", "focusin", "wheel", "scroll"] as const;
    events.forEach(event => document.addEventListener(event, noteUpdateInteraction, true));
    const probe = (event: MessageEvent) => {
      if (event.data?.type === "SAME_PAGE_UPDATE_FAILURE") rememberUpdateFailure(event.data);
      if (event.data?.type === "SAME_PAGE_SHELL_PROBE") event.ports[0]?.postMessage({ buildId, cacheName: "" });
      if (event.data?.type === "SAME_PAGE_UPDATE_PROBE") {
        const manual = event.data.automatic !== true && requested.current;
        event.ports[0]?.postMessage(event.data.requested === true && canAcceptUpdate(manual, isAssetBootstrap(navigator.serviceWorker.controller)));
      }
    };
    navigator.serviceWorker?.addEventListener("message", probe);
    // Only complete an already-authorized handover; idle time never starts one.
    const timer = window.setInterval(reloadWhenSafe, updateTickMs);
    return () => { clearInterval(timer); events.forEach(event => document.removeEventListener(event, noteUpdateInteraction, true)); navigator.serviceWorker?.removeEventListener("message", probe); };
  }, [reloadWhenSafe, requested]);
  return <ReleaseChannelMonitor />;
}

function usePageRecovery(requested: React.RefObject<boolean>) {
  // A late controllerchange and a shell audit can finish together. A second
  // reload would cancel the first navigation in WebKit.
  const reloading = useRef(false);
  const reload = useCallback((explicitRecovery = false) => {
    if (reloading.current) return;
    reloading.current = true;
    if (!requested.current && !explicitRecovery) {
      try { sessionStorage.setItem(updateReloadKey, buildId + ":" + Date.now()); }
      catch { /* Never block an approved reload for a toast. */ }
    }
    window.location.reload();
  }, [requested]);
  const { pathname } = useLocation();
  const current = useRef<ShellRecovery | null>(null);
  const check = useCallback(() => { if (!reloading.current) void current.current?.check(); }, [reloading]);
  // Page recovery belongs to this document, not to an SW registration attempt.
  // A late registration must not lose an explicitly requested, deferred reload.
  useEffect(() => {
    const recovery = new ShellRecovery(reload);
    current.current = recovery;
    const visible = () => { if (document.visibilityState === "visible") check(); };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) check(); };
    const signals = ["vite:preloadError", "same-page-check-update", "same-page-apply-update", "online"] as const;
    const timer = setInterval(recovery.tick, updateTickMs);
    window.addEventListener("pageshow", restored);
    signals.forEach(event => window.addEventListener(event, check));
    window.addEventListener("same-page-recover-page", recovery.requestReload);
    document.addEventListener("visibilitychange", visible);
    return () => {
      recovery.dispose(); clearInterval(timer);
      window.removeEventListener("pageshow", restored);
      signals.forEach(event => window.removeEventListener(event, check));
      window.removeEventListener("same-page-recover-page", recovery.requestReload);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [check, reload]);
  useEffect(() => { if (pathname === "/about") check(); }, [pathname, check]);
  return { reload, checkShell: check };
}
