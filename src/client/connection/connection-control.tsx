import { useAppLocale, useMessages } from "../../i18n";
import { ChevronRight, Wifi, WifiOff, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button, Heading, Modal, ModalOverlay } from "react-aria-components";
import { Link } from "react-router-dom";

import { authClient } from "../auth/auth-client";
import { useNetworkStatus } from "../platform/use-network-status";
import { Dialog } from "../navigation/overlays";
import { connections, connectionsEnabled, connectionWebsites, setConnectionMode } from "./connection";
import { observeHealth } from "./sampling";
import { freshnessMs, routeAvailability } from "./presentation";
import "./connection.css";

const OfflineContext = createContext(false);
export function OfflineConnectionHelp({ children }: { children: ReactNode }) {
  return useContext(OfflineContext) ? children : null;
}

type HelpContext = { help: ReactNode; setHelp: React.Dispatch<React.SetStateAction<ReactNode>> };
const ConnectionHelpContext = createContext<HelpContext | null>(null);

export function ConnectionHelpProvider({ children }: { children: ReactNode }) {
  const [help, setHelp] = useState<ReactNode>(null);
  return <ConnectionHelpContext value={{ help, setHelp }}>{children}</ConnectionHelpContext>;
}

export function ConnectionHelp({ children }: { children?: ReactNode }) {
  const setHelp = useContext(ConnectionHelpContext)?.setHelp;
  useEffect(() => {
    if (!setHelp) return;
    setHelp(children);
    return () => setHelp(current => current === children ? null : current);
  }, [children, setHelp]);
  return null;
}

export function ConnectionControl() {
  const help = useContext(ConnectionHelpContext)?.help;
  return connectionsEnabled ? <ConnectionButton floating>{help}</ConnectionButton> : null;
}

export function ConnectionSettings() {
  return connectionsEnabled ? <ConnectionButton /> : null;
}

function ConnectionButton({ floating = false, children }: { floating?: boolean; children?: ReactNode }) {
  const t = useMessages("system");
  const { locale } = useAppLocale();
  const routes = connections.routes;
  const names = { direct: t("connectionControl.direct"), backup: t("connectionControl.backup"), backup2: t("connectionControl.backup2") };
  const providers = { direct: "Cloudflare", backup: t("connectionControl.backupProvider"), backup2: "Google Cloud" };
  const state = useSyncExternalStore(connections.subscribe, connections.getSnapshot);
  const session = authClient.useSession();
  const browserOnline = useNetworkStatus();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const checkOnReturn = useRef(false);
  const lastRecovery = useRef(0);
  useEffect(() => {
    if (!open) return;
    const stop = observeHealth(connections, document, () => setNow(Date.now()));
    const clock = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1000);
    return () => { stop(); clearInterval(clock); };
  }, [open, state.mode]);
  const health = state.health[state.active];
  const sample = state.samples[state.active].at(-1);
  const availability = routeAvailability(health, sample, now);
  const latestAt = Math.max(health.checkedAt ?? 0, sample?.at ?? 0);
  // A closed panel has no sampling clock. Expire the floating button's evidence
  // once, without polling the network or waking the page every second.
  useEffect(() => {
    if (open || browserOnline || latestAt <= state.browserOfflineAt) return;
    const remaining = latestAt + freshnessMs + 1 - Date.now();
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, remaining));
    return () => clearTimeout(timer);
  }, [open, browserOnline, latestAt, state.browserOfflineAt]);
  const browserOffline = !browserOnline && (latestAt <= state.browserOfflineAt || availability !== "available");
  const disconnected = availability === "unavailable";
  const working = state.checking || state.preparing;
  const attention = browserOffline || (state.routesExhausted && !working && !state.attempting);
  const pendingIdentity = state.identity[state.active] !== "ready";
  const accessibleStatus = browserOffline ? t("connection.browserOffline")
    : pendingIdentity && availability === "available" ? t("connectionControl.current", { route: names[state.active], status: t("connection.pendingConfirmation") })
    : state.mode === "auto" ? t("connectionControl.connectionIssue")
    : t("connectionControl.current", { route: names[state.mode], status: t("connection.offlineDetail") });
  const currentStatus = browserOffline ? t("connection.browserOfflineDetail") : disconnected ? t("connection.offlineDetail")
    : availability === "stale" || availability === "unknown" ? t("connection.pendingCheck")
    : pendingIdentity ? t("connection.pendingConfirmation") : "";
  const refetch = session.refetch;
  const needsSessionRecovery = Boolean(session.error) || !session.data?.user;
  const check = useCallback(async () => {
    const previous = connections.getSnapshot();
    await connections.check();
    const result = connections.getSnapshot();
    // A shared check may still be preparing credentials for a pre-offline probe.
    if (previous.checking && !navigator.onLine && !document.hidden &&
        (result.health[result.active].checkedAt ?? 0) <= previous.browserOfflineAt) await connections.check();
    // Health alone cannot establish identity, permissions or completed writes.
    if (needsSessionRecovery || previous.active !== connections.getSnapshot().active) await refetch();
  }, [refetch, needsSessionRecovery]);
  useEffect(() => {
    if (!floating) return;
    const recover = () => {
      if (document.hidden) return;
      const returnedAt = Date.now();
      setNow(returnedAt);
      const needsCheck = !browserOnline || !navigator.onLine || state.routesExhausted;
      if (!checkOnReturn.current && (!needsCheck || returnedAt - lastRecovery.current < 30_000)) return;
      checkOnReturn.current = false;
      lastRecovery.current = returnedAt;
      void check();
    };
    const onOnline = () => {
      checkOnReturn.current = true;
      recover();
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", recover);
    return () => { window.removeEventListener("online", onOnline); document.removeEventListener("visibilitychange", recover); };
  }, [state.routesExhausted, check, floating, browserOnline]);
  const openPanel = () => { setNow(Date.now()); setOpen(true); void check(); };
  return <>
    {floating ? (attention && <Button className="connection-fab" aria-label={[t("connectionControl.title"), accessibleStatus].join(locale.startsWith("zh-") ? "，" : ", ")}
      aria-haspopup="dialog" aria-expanded={open} onPress={openPanel}>
      <WifiOff size={19} aria-hidden="true" />
    </Button>) : <Button className="workspace-settings-row" aria-haspopup="dialog" aria-expanded={open} onPress={openPanel}>
      <Wifi size={18} aria-hidden="true" /><span>{t("connectionControl.title")}</span><ChevronRight size={16} aria-hidden="true" />
    </Button>}
    <ModalOverlay className="modal-overlay" isOpen={open} onOpenChange={setOpen} isDismissable>
      <Modal className="app-modal app-modal--compact"><Dialog className="app-dialog connection-dialog" aria-label={t("connectionControl.title")}>
        <div className="connection-heading"><Heading slot="title">{t("connectionControl.title")}</Heading><Button className="icon-button" onPress={() => setOpen(false)} aria-label={t("connectionControl.close")}><X size={20} aria-hidden="true" /></Button></div>

        <p className="connection-current" role="status">{state.attempting
          ? t("connectionControl.trying", { route: names[state.attempting] }) + (browserOffline ? t("connection.browserOfflineDetail") : "")
          : t("connectionControl.current", { route: names[state.active], status: currentStatus })}</p>
        {window.location.origin === connectionWebsites.backup && <p className="connection-origin-note">{t("connectionControl.backupSiteNote")}</p>}
        <OfflineContext value={browserOffline}>{children}</OfflineContext>
        {state.mode !== "auto" && <p className="connection-copy">{t("connectionControl.manualActive")}</p>}
        <details className="connection-help">
          <summary>{t("connectionControl.manualSelection")}</summary>
          <p>{t("connectionControl.manualDuration")}</p>
          <fieldset className="connection-modes"><legend className="visually-hidden">{t("connectionControl.selection")}</legend>
            {(["auto", ...routes] as const).map(mode => <label key={mode} data-selected={state.mode === mode}>
              <input type="radio" name="connection-mode" value={mode} checked={state.mode === mode} onChange={() => { setConnectionMode(mode); void check(); }} />
              <span className="connection-mode-label">{mode === "auto" ? <>{t("connectionControl.automatic")}<span className="connection-recommended">{t("connectionControl.recommended")}</span></> : names[mode]}</span>
            </label>)}
          </fieldset>
        </details>
        <ul className="connection-routes">{routes.map(route => {
          const samples = state.samples[route];
          const latest = samples.at(-1);
          const stale = Boolean(latest && now - latest.at > freshnessMs);
          const health = latest ? { state: latest.state } : { state: "unknown" };
          const age = latest ? Math.max(0, Math.floor((now - latest.at) / 1000)) : null;
          const freshness = document.hidden ? t("connectionControl.paused") : stale ? t("connectionControl.stale") : age === null ? t("connectionControl.checking") : age < 1 ? t("connectionControl.checkedNow") : t("connectionControl.checkedSecondsAgo", { seconds: age });
          const result = state.identity[route] === "conflict" ? t("connectionControl.conflictingAccount") : health.state === "reachable" ? t("connectionControl.reachable") : health.state === "unreachable" ? t("connectionControl.unreachable") : t("connectionControl.unchecked");
          const conflict = state.identity[route] === "conflict";
          return <li key={route}><div><strong>{names[route]}</strong><span className={`connection-health connection-health--${conflict ? "conflict" : stale ? "unknown" : health.state}`}>
            {stale && !conflict ? t("connectionControl.expired") : result}</span></div>
            <details className="connection-samples"><summary className="connection-observation" aria-label={t("connectionControl.sampleDetails", { route: names[route], freshness, count: samples.length })}><span className="connection-trail" aria-hidden="true">{Array.from({ length: 20 }, (_, i) => {
              const sample = samples[i - (20 - samples.length)];
              return <i key={i} data-result={sample?.state ?? "unknown"} />;
            })}</span><small>{freshness}</small></summary>
              <p>{providers[route]} {t("connectionControl.sampleLimits")}</p>
              <p>{t("connectionControl.sampleLegend")}</p>
              {samples.length ? <ol>{[...samples].reverse().map((sample, i) => <li key={i}><time dateTime={new Date(sample.at).toISOString()}>{new Date(sample.at).toLocaleTimeString(locale)}</time> · {sample.state === "reachable" && sample.latency !== null ? t("connectionControl.sampleReachable", { latency: sample.latency }) : t("connectionControl.sampleUnreachable")}</li>)}</ol> : <p>{t("connectionControl.noSamples")}</p>}
            </details>
          </li>;
        })}</ul>
        {(Boolean(session.error) || disconnected && needsSessionRecovery || routes.some(route => state.identity[route] === "conflict" || state.identity[route] === "unprepared")) && <Button className="secondary-button" isDisabled={working || session.isRefetching} onPress={() => void check()}>{working ? t("connectionControl.recovering") : t("connectionControl.restore")}</Button>}
        <details className="connection-help"><summary>{t("connectionControl.help")}</summary>
          <p>{t.rich("connection.browserOfflineHelp", { term: chunks => <strong>{chunks}</strong> })}</p>
          <p>{t.rich("connection.issueHelp", { term: chunks => <strong>{chunks}</strong> })}</p>
          <p>{t.rich("connection.identityHelp", { term: chunks => <strong>{chunks}</strong> })}</p>
          <p>{t.rich("connection.reachableHelp", { term: chunks => <strong>{chunks}</strong> })}</p>
          <p>{t("connection.statusScope")}</p>
          <p>{t("connectionControl.availabilityNote")}</p>
          <p>{t("connectionControl.troubleshooting")}</p>
        </details>
        {routes.some(route => state.identity[route] === "conflict") && <p role="status" className="connection-copy">{t("connectionControl.resolveConflict")}</p>}
        {state.health[state.active].state === "reachable" && !working && state.identity[state.active] === "unprepared" && <p className="connection-copy" role="status">{t("connectionControl.confirmLogin")} {!session.data?.user && t.rich("connection.relogin", { login: chunks => <Link to="/login" onClick={() => setOpen(false)}>{chunks}</Link> })}</p>}
      </Dialog></Modal>
    </ModalOverlay>
  </>;
}
