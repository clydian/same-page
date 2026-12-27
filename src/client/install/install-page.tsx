import { useMessages } from "../../i18n";
import { connectionFetch } from "../connection/connection";
import { assetUrl } from "../../shared/asset-url";
import { InstallCompletion } from "./install-completion";
import { prepareInstallLink } from "./install-transfer";
import { useLiveQuery } from "dexie-react-hooks";
import { localDatabase } from "../platform/local-database";
import { currentLocalOwnerKey } from "../platform/local-workspace";
import { GUEST_NOTE_LAYER_ID } from "../annotations/guest-notes";
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Button } from "react-aria-components";
import { guestSessionResponseSchema } from "../../shared/choirs";
import { loginHref } from "../auth/login-return";
import { useApplicationIdentity } from "../auth/application-identity";
import { activateGuestLocalOwner } from "../platform/local-workspace";
import { desktopInstallGuide, detectInstallGuide, useInstall } from "./install-context";
import CopyInstallLink from "./copy-install-link";
import { InstallButton } from "./install-entry";
import { AndroidInstallOption } from "./android-install-option";
import { InstallSteps } from "./install-steps";

export default function InstallPage() {
  const t = useMessages("system");
  const entry = useMessages("entry");
  const location = useLocation();
  const navigate = useNavigate();
  const identity = useApplicationIdentity();
  const install = useInstall();
  const guide = detectInstallGuide(navigator.userAgent, navigator.maxTouchPoints);
  const external = guide.endsWith("external");
  const [token] = useState(() => new URLSearchParams(location.hash.slice(1)).get("handoff"));
  const [driveId] = useState(() => new URLSearchParams(location.search).get("drive"));
  const drivePath = driveId ? `/choirs/${encodeURIComponent(driveId)}` : null;
  const direct = !token && !driveId;
  const [link, setLink] = useState(token || direct ? window.location.href : "");
  const [destination, setDestination] = useState<string | null>(direct ? "/" : null);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const checking = identity.restoring || identity.onlineState === "checking";
  const localUserId = identity.localUserId;
  const hasNotes = useLiveQuery(async () => {
    const owner = await currentLocalOwnerKey();
    if (!external || !owner?.startsWith("guest:")) return false;
    return Boolean(await localDatabase.annotations.where("ownerKey").equals(owner)
      .filter(note => (!driveId || note.choirId === driveId) && note.layerId === GUEST_NOTE_LAYER_ID && !note.deleted).first());
  }, [external, driveId], false);

  useEffect(() => {
    if (direct || checking) return;
    let active = true;
    const controller = new AbortController();
    async function prepare() {
      try {
        if (external) {
          if (token) return;
          if (!driveId) throw new Error("missing");
          const prepared = await prepareInstallLink(driveId, controller.signal);
          if (!active) return;
          if (!prepared) {
            setNeedsLogin(true);
            setLink(new URL(`/app/install?drive=${encodeURIComponent(driveId)}`, window.location.origin).href);
            return;
          }
          const url = new URL(prepared);
          // WeChat's menu must carry the bridge too, not just Copy.
          await navigate("/install" + url.search + url.hash, { replace: true });
          if (active) setLink(prepared);
          return;
        }
        // Remove the bearer fragment before making a request. Keep it only in
        // this mounted component for explicit retries after transient failures.
        if (token) await navigate("/install", { replace: true });
        controller.signal.throwIfAborted();
        const response = token
          ? await connectionFetch("/api/guest/install-handoff/redeem", { method: "POST", signal: controller.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) })
          : await connectionFetch("/api/guest/session", { cache: "no-store", signal: controller.signal });
        const missingGuest = !token && response.status === 401;
        if (!response.ok && !missingGuest) {
          throw new Error(token && response.status === 401 ? "expired" : "network");
        }
        const guest = response.ok ? guestSessionResponseSchema.parse(await response.json()) : null;
        if (!active) return;
        // A member's install link carries a destination, not a guest credential.
        // A different browser may still have a valid guest cookie for another drive.
        if (!guest || (!token && guest.choir.id !== driveId)) {
          setNeedsLogin(true);
          setDestination(drivePath);
          return;
        }
        setNeedsLogin(false);
        if (!localUserId) await activateGuestLocalOwner(guest.choir.id, controller.signal);
        if (active) setDestination(`/choirs/${guest.choir.id}`);
      } catch (cause) {
        if (active && !controller.signal.aborted) setError(cause instanceof Error && cause.message === "expired" ? "installPage.expired" : "installPage.resumeFailed");
      }
    }
    void prepare();
    return () => { active = false; controller.abort(); };
  }, [direct, checking, external, token, driveId, drivePath, localUserId, attempt, navigate]);

  const ready = external ? Boolean(link) : Boolean(destination);
  const loginTarget = !external && needsLogin && identity.onlineState === "signed-out" ? destination : null;
  const inApp = install?.runningInApp;
  const complete = install?.requested || install?.hidden;
  const showGuide = ready && !error && !complete;
  const android = guide === "android";
  const nativeButton = install?.promptInstall ? <InstallButton native className="primary-button install-native" /> : null;
  const unknownDesktop = guide === "desktop" && desktopInstallGuide(navigator.userAgent) === "other";
  const title = inApp && ready && !error ? t("installPage.launched")
    : external ? t(guide === "ios-external" ? "installPage.openSafari" : "installPage.openBrowser")
    : t("installEntry.install");
  return <main className="install-page page-shell">
    <Link className="install-brand" to="/" state={{ home: true }}><img src={assetUrl("icon-192.png")} alt="" width="48" height="48" /><span>{t("installPage.brand")}</span></Link>
    <div className="install-page-card">
      <h1>{title}</h1>
      {!ready && !error && <p role="status">{t("installPage.preparing")}</p>}
      {error && <div role="alert">
        <p>{t(error)}</p>
        {error !== "installPage.expired" && <Button className="secondary-button" onPress={() => { setError(""); setAttempt(value => value + 1); }}>{t("installPage.retry")}</Button>}
      </div>}
      {loginTarget && <>
        {showGuide && <p className="install-platform-note">{t("installPage.signInAfterSwitch")}</p>}
        <Link className="primary-button install-native" to={loginHref(loginTarget)} state={{ home: true }}>{entry("authIdentify")}</Link>
      </>}
      {showGuide && <>
        {android ? <AndroidInstallOption page>{nativeButton}</AndroidInstallOption> : nativeButton ?? <InstallSteps guide={guide} />}
        {external && hasNotes && <p className="install-note">{t("installPage.localNotes")}</p>}
        {!direct && external && <p className="install-note">{needsLogin ? t("installPage.signInAfterSwitch") : t("installPage.resume")}</p>}
      </>}
      {complete && !inApp && ready && !error && <InstallCompletion guide={guide} />}
      {!loginTarget && (ready || external || error) && <Link className={inApp || error ? "primary-button install-continue" : "install-skip"}
        to={destination ?? drivePath ?? "/"} state={{ home: true }}>
        {t("installPage.skip")}
      </Link>}
      {ready && !error && !external && !inApp && (!unknownDesktop || nativeButton || complete) && <p className="install-note">{t("installPage.firstOpen")}</p>}
      {showGuide && (!unknownDesktop || nativeButton) && <details className="install-fallback">
        <summary>{t(external ? "installPage.missingBrowser" : "installPage.trouble")}</summary>
        {external ? <>
          <p>{t("install.copyInto", { browser: guide === "ios-external" ? " Safari " : t("install.systemBrowser") })}</p>
          <CopyInstallLink url={link} />
        </> : <>
          {nativeButton && !android && <InstallSteps guide={guide} />}
          {android ? <>
            <p>{t("installFaq.androidNetwork")}</p>
            <p>{t("installProvider.androidHelp")}</p>
          </> : guide === "desktop" ? !unknownDesktop && <p>{t("installFaq.missing")}</p> : <>
            <p>{t("installProvider.safariHelp")}</p>
            <p>{t("installFaq.ios")}</p>
          </>}
        </>}
      </details>}
    </div>
  </main>;
}
