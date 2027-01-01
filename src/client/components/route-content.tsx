import { useMessages } from "../../i18n";
import { diagnosticErrorType, recordFailure } from "../diagnostics/diagnostics";
import { ReaderShell } from "../navigation/reader-loading";
import { driveSettingsParent } from "../navigation/drive-history";
import { PitchMonitorRouteFeedback } from "../pitch-monitor/pitch-monitor-shell";
import { appLaunchPath } from "../pwa-navigation";
import { Component, Suspense, useState, type ComponentType, type ReactNode } from "react";
import { Link, useLocation, useMatch } from "react-router-dom";
import { DrivePage } from "../score-library/drive-page";
import { AppHeader } from "./app-header";
import { BottomNavigation } from "./bottom-navigation";
import { OrdinaryPage } from "./ordinary-page";
import { TaskHeader } from "./task-header";
import { LoadingStatus } from "./loading-status";
import { RouteFailure } from "./route-failure";
import { driveSettingsTitleKey } from "./route-titles";

// Keep the lazy type stable above Suspense during this visit. React also
// caches rejections on that type, so the next visit needs a fresh one.
export function PreloadedRoute({ route, resetKey }: { route: { createPage: () => ComponentType }; resetKey?: string }) {
  const [Page] = useState(route.createPage);
  return <RouteContent resetKey={resetKey}><Page /></RouteContent>;
}

export function RouteContent({ children, showHeader = true, resetKey }: { children: ReactNode; showHeader?: boolean; resetKey?: string }) {
  const { pathname } = useLocation();
  return <RouteErrorBoundary key={resetKey ?? pathname} fallback={<RouteFeedback failed showHeader={showHeader} />}>
    <Suspense fallback={<RouteFeedback showHeader={showHeader} />}>{children}</Suspense>
  </RouteErrorBoundary>;
}

export function RouteFeedback({ failed = false, showHeader = true }: { failed?: boolean; showHeader?: boolean }) {
  const t = useMessages("common");
  const practice = useMessages("practice");
  const library = useMessages("library");
  const glossary = useMessages("glossary");
  const { pathname, search, state } = useLocation();
  const readerDrive = useMatch("/choirs/:choirId/scores/:scoreId")?.params.choirId;
  const drive = pathname.match(/^\/choirs\/([^/]+)/)?.[1];
  const schedule = /^\/choirs\/[^/]+\/events(?:\/|$)/.test(pathname);
  const drivePath = drive ? `/choirs/${drive}` : "";
  const tab = /\/tools\/?$/.test(pathname) ? "tools" : /\/mine\/?$/.test(pathname) ? "mine" : drive && /\/drives\/?$/.test(pathname) ? "home" : undefined;
  if (/\/tools\/pitch-monitor\/?$/.test(pathname)) return <PitchMonitorRouteFeedback failed={failed} />;
  if (!failed && drive && (pathname === drivePath || /^\/choirs\/[^/]+\/materials(?:\/[^/]+)?\/?$/.test(pathname))) {
    return <DrivePage choirId={drive} insideFiles={pathname !== drivePath} />;
  }
  if (!failed && readerDrive) return <ReaderShell pending={{ choirId: readerDrive }} />;
  const metronome = /\/tools\/metronome\/?$/.test(pathname);
  const musicGlossary = /\/tools\/music-glossary\/?$/.test(pathname);
  const piano = /\/tools\/piano\/?$/.test(pathname);
  const title = metronome ? practice("metronome")
    : musicGlossary ? glossary("title")
    : piano ? practice("piano.title")
    : schedule ? library("events.title")
    : tab ? t(tab)
    : pathname.includes("/scores/") ? t("reader")
    : pathname.endsWith("/settings") ? t("driveSettings")
    : pathname.endsWith("/preferences") ? t("readingPreferences")
    : pathname.includes("/shared-layers") ? t("sharedLayers")
    : pathname.endsWith("/memberships") ? t("membership")
    : pathname === "/login" ? t("signIn")
    : pathname === "/user/lifecycle" ? t("accountLifecycle")
    : pathname.endsWith("/sight-singing") ? practice("sightPractice")
    : pathname.endsWith("/rhythm") ? practice("rhythmPractice")
    : pathname.endsWith("/me") ? t("driveIdentity")
    : pathname === "/appearance" ? t("appearance")
    : pathname === "/user" ? t("account")
    : pathname.includes("/settings/") ? t(driveSettingsTitleKey(pathname.split("/settings/")[1]))
    : pathname === "/help" ? t("help")
    : pathname === "/about" ? t("about")
    : pathname === "/diagnostics" ? t("feedback")
    : pathname === "/privacy" ? t("privacy") : drive ? t("scoreDrive") : t("brandShort");
  const home = pathname === "/" || pathname === appLaunchPath || pathname === "/drives";
  const backTo = metronome || musicGlossary || piano ? `${drivePath}/tools${search}`
    : schedule ? drivePath + "/drives"
    : drive ? driveSettingsParent(drive, state?.driveSettingsReturn) : "/drives";
  const back = drive && pathname !== drivePath
    ? { to: schedule ? backTo : drivePath, label: t("backToDrive") }
    : { to: "/", label: t("backHome") };
  const feedback = <div className={failed ? "app-page route-feedback--failed" : "app-page"}>
    {!home && !tab && showHeader && <TaskHeader title={title} backTo={backTo} />}
    {home && <AppHeader />}
    <main className={failed ? "page-shell route-feedback__failure" : "page-shell"}>
      {(tab || home) && <h1 className="visually-hidden">{title}</h1>}
      {failed ? <RouteFailure title={title} back={back} /> : <>
        <LoadingStatus page>{t("routeLoading", { title })}</LoadingStatus>
        <Link className="text-button" state={{ home: true }} to={back.to}>{back.label}</Link>
      </>}
    </main>
    {tab && <BottomNavigation choirId={drive} active={tab} />}
  </div>;
  return readerDrive || piano ? <OrdinaryPage>{feedback}</OrdinaryPage> : feedback;
}

export class RouteErrorBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) {
    recordFailure({ operation: "other", category: "internal", stage: "decode",
      step: "route-render", errorType: diagnosticErrorType(error) });
  }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}
