import type { StartupFacts } from "../diagnostics/startup";
import { FeedbackMessage } from "../components/feedback-message";
import { useFeedbackMessage } from "../components/use-feedback-message";
import { useMessages } from "../../i18n";
import { ResourcePreparation } from "../updates/resource-preparation";
import { assetUrl } from "../../shared/asset-url";
import { AndroidInstallOption } from "./android-install-option";
import { InstallCompletion } from "./install-completion";
import { InstallSteps } from "./install-steps";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Button, Heading, Modal, ModalOverlay } from "react-aria-components";
import { Download, X } from "lucide-react";
import { Dialog } from "../navigation/overlays";
import { desktopInstallGuide, detectInstallGuide, InstallContext } from "./install-context";
import { canSuggestInstall, dismissInstallSuggestion, rememberAppSeen } from "./install-suggestion";
import { isPracticePath } from "../sight-singing/question-link";
import { CopyInstallLink } from "./install-entry";
import "./install.css";

type InstallChoice = { outcome: "accepted" | "dismissed" };
interface InstallPromptEvent extends Event {
  prompt(): Promise<InstallChoice | void>;
  userChoice?: Promise<InstallChoice>;
}

const appModes = ["standalone", "minimal-ui", "window-controls-overlay", "fullscreen"] as const;
function displayMode(): StartupFacts["mode"] {
  // Older APKs can still open / in a Custom Tab.
  if (/^android-app:\/\/com\.clyapps\.samepage(?:\/|$)/.test(document.referrer)) return "android-referrer";
  if ("standalone" in navigator && navigator.standalone === true) return "standalone";
  return appModes.find(mode => window.matchMedia?.(`(display-mode: ${mode})`).matches) ?? "browser";
}

// Keep the App registration and its offline cache keyed to /app/. An older
// installed icon can still navigate to /app, outside that scope.
async function supportLegacyLaunch() {
  let rootLaunch = false;
  if ("standalone" in navigator && navigator.standalone === true) {
    try {
      rootLaunch = sessionStorage.getItem("same-page:root-launch") === "1";
      sessionStorage.removeItem("same-page:root-launch");
    } catch { /* Storage is optional. */ }
  }
  const workers = navigator.serviceWorker;
  if (!workers || (await workers.ready).scope !== location.origin + "/app/") return;
  const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const redirectedHome = navigation?.redirectCount && new URL(navigation.name).pathname === "/app/";
  if (!redirectedHome && !await caches.has("same-page-shell-registry-v1:" + encodeURIComponent(location.origin + "/"))) return;
  // A root launch uses location.replace, never an HTTP redirect. Require the
  // old shell registry and leave any pending root retirement alone.
  if (rootLaunch && !redirectedHome && !await workers.getRegistration("/")) {
    await workers.register("/legacy-root.js", { scope: "/" }).catch(() => { /* Still support /app. */ });
  }
  if ((await workers.getRegistration("/app"))?.scope === location.origin + "/app") return;
  await workers.register("/legacy-launch.js", { scope: "/app" });
}

export function InstallProvider({ children }: { children: ReactNode }) {
  const t = useMessages("system");
  const { pathname, search } = useLocation();
  const questionPath = pathname + search;
  const navigate = useNavigate();
  const deviceGuide = detectInstallGuide(navigator.userAgent, navigator.maxTouchPoints);
  const ios = deviceGuide === "safari" || deviceGuide.startsWith("ios");
  const [installed, setInstalled] = useState(false);
  const [browser, setBrowser] = useState(false);
  // Browser fullscreen can have no fullscreenElement, even on Android.
  // Keep the old TWA fallback for launch recovery only.
  const [launchMode] = useState(displayMode);
  const launchedInApp = launchMode !== "browser" && launchMode !== "fullscreen";
  const [legacyAppLaunch] = useState(() => launchedInApp ||
    (launchMode === "fullscreen" && pathname === "/" && /Android/.test(navigator.userAgent)));
  const [runningInApp, setRunningInApp] = useState(launchedInApp);
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null);
  const promptRef = useRef<InstallPromptEvent | null>(null);
  const busyRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [requested, setRequested] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [promptUsed, setPromptUsed] = useState(false);
  const [busy, setBusy] = useState(false);
  const feedback = useFeedbackMessage();
  const guide = deviceGuide;
  useEffect(() => {
    if (legacyAppLaunch) void supportLegacyLaunch().catch(() => { /* Optional, never block the main App. */ });
  }, [legacyAppLaunch]);

  useEffect(() => {
    const inAppMode = () => {
      const mode = displayMode();
      return mode === "fullscreen" ? launchedInApp : mode !== "browser";
    };
    const ready = (event: Event) => {
      const offer = event as InstallPromptEvent;
      if (deviceGuide.endsWith("external") || inAppMode() || typeof offer.prompt !== "function") return;
      rememberAppSeen(false);
      // Leave the browser's own install UI enabled. It can consume the offer
      // before the user ever presses an in-app install button.
      promptRef.current = offer;
      setPrompt(offer);
      const finish = (choice?: InstallChoice) => {
        if (promptRef.current !== offer) return;
        promptRef.current = null;
        setPrompt(null);
        if (choice?.outcome === "accepted") setRequested(true);
        if (choice?.outcome === "dismissed") setDismissed(true);
      };
      void offer.userChoice?.then(finish, () => finish());
    };
    const complete = () => {
      rememberAppSeen(true);
      promptRef.current = null;
      setInstalled(true);
      setRequested(true);
      setPrompt(null);
    };
    const queries = [...appModes, "browser"].map(mode => window.matchMedia?.(`(display-mode: ${mode})`));
    const modeChanged = () => {
      // Fullscreen API use while reading does not change the launch mode.
      if (document.fullscreenElement) return;
      const app = inAppMode();
      setRunningInApp(app);
      setBrowser(!app && document.visibilityState === "visible" && window.matchMedia?.("(display-mode: browser)").matches);
      if (app) {
        promptRef.current = null;
        setPrompt(null);
        rememberAppSeen(true);
        setOpen(false);
      }
    };
    window.addEventListener("pageshow", modeChanged);
    document.addEventListener("visibilitychange", modeChanged);
    window.addEventListener("beforeinstallprompt", ready);
    window.addEventListener("appinstalled", complete);
    queries.forEach(query => query?.addEventListener("change", modeChanged));
    // Re-read after subscribing in case the launch mode settled during mount.
    modeChanged();
    return () => {
      window.removeEventListener("pageshow", modeChanged);
      document.removeEventListener("visibilitychange", modeChanged);
      window.removeEventListener("beforeinstallprompt", ready);
      window.removeEventListener("appinstalled", complete);
      queries.forEach(query => query?.removeEventListener("change", modeChanged));
    };
  }, [deviceGuide, launchedInApp]);
  const installPage = /^\/install\/?$/.test(pathname);
  const install = async () => {
    const event = promptRef.current;
    if (!event || busyRef.current) return;
    feedback.dismiss();
    busyRef.current = true;
    promptRef.current = null;
    setBusy(true);
    setPromptUsed(true);
    setPrompt(null); // A browser event can only be consumed once.
    try {
      const result = await event.prompt() ?? await event.userChoice;
      if (!result) throw new Error("missing_install_choice");
      if (result.outcome === "accepted") setRequested(true);
      else if (open || installPage) feedback.setMessage(t("installProvider.cancelled"), { duration: 5000 });
    } catch {
      if (!open && !installPage) setOpen(true);
      feedback.setMessage(t("installProvider.promptFailed"), { duration: 5000 });
    } finally { busyRef.current = false; setBusy(false); }
  };
  const show = () => {
    const drive = /^\/choirs\/([^/]+)/.exec(pathname)?.[1];
    if (deviceGuide.endsWith("external") && drive) {
      void navigate(`/install?drive=${encodeURIComponent(drive)}`);
      return;
    }
    feedback.dismiss(); setOpen(true);
  };
  const external = guide.endsWith("external");
  const android = deviceGuide.startsWith("android") || guide.startsWith("android");
  const hidden = runningInApp || installed;
  const hasGuide = guide !== "desktop" || Boolean(prompt) || desktopInstallGuide(navigator.userAgent) !== "other";
  const suggest = browser && hasGuide && !hidden && !requested && !dismissed && canSuggestInstall();
  const nativeAvailable = !external && typeof prompt?.prompt === "function";
  const dismissSuggestion = () => {
    setDismissed(true);
    dismissInstallSuggestion();
  };
  return <InstallContext value={{
    hidden, runningInApp, legacyAppLaunch, launchMode, requested, nativeAvailable, suggest, open: show, dismissSuggestion,
    // A new offer can be used on the explicit install page without repeating a drive suggestion.
    promptInstall: nativeAvailable && !busy && !hidden && !requested && (installPage || (suggest && !promptUsed)) ? () => void install() : null,
  }}>
    {children}
    {!open && installPage && !requested && <FeedbackMessage feedback={feedback} />}
    <ModalOverlay className="modal-overlay" isOpen={open && !runningInApp} onOpenChange={setOpen} isDismissable>
      <Modal className="app-modal install-modal"><Dialog className="app-dialog install-dialog">
        <div className="dialog-heading"><Heading slot="title">{guide === "android" ? t("installProvider.install") : guide === "desktop" ? t("installProvider.add") : t("installSteps.homeScreen")}</Heading><Button className="icon-button" aria-label={t("installProvider.close")} onPress={() => setOpen(false)}><X size={22} /></Button></div>
        <div className="install-intro"><img src={assetUrl("icon-192.png")} width="56" height="56" alt="" /><div><strong>{t("installProvider.rehearse")}</strong><p>{guide === "desktop" ? t("installProvider.intro") : t("installEntry.addApp")}</p></div></div>
        {!external && <ResourcePreparation install />}
        {requested ? <InstallCompletion guide={guide} /> : <>
        {external && <p className="install-platform-note">{ios ? t("installProvider.useSafari") : t("installProvider.useBrowser")}</p>}
        {guide === "android" ? <AndroidInstallOption>
          {prompt ? <Button className="primary-button install-native" isDisabled={busy} onPress={() => void install()}><Download size={18} />{t("installSteps.homeScreen")}</Button> : null}
        </AndroidInstallOption> : prompt && !external ? <Button className="primary-button install-native" isDisabled={busy} onPress={() => void install()}><Download size={18} />{t("installProvider.add")}</Button> : <InstallSteps guide={guide} />}
        <details className="install-fallback"><summary>{external ? t("installProvider.optionMissing") : t("installProvider.trouble")}</summary>
          {!external && ios && <p>{t("installProvider.safariHelp")}</p>}
          {!external && android && <><p>{t("installProvider.androidHelp")}</p><p>{t("installProvider.switchBrowser")}</p></>}
          {prompt && !android && <InstallSteps guide={guide} />}
          <CopyInstallLink url={isPracticePath(questionPath) ? new URL("/app" + questionPath, window.location.origin).href : undefined} />
        </details>
        <FeedbackMessage feedback={feedback} />
        {!external && <p className="install-note">{guide === "desktop" ? t("installProvider.openApp") : t("installSteps.launch")}</p>}
        </>}
      </Dialog></Modal>
    </ModalOverlay>
  </InstallContext>;
}
