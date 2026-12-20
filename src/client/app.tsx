import { useApplicationIdentity } from "./auth/application-identity";
import { FeedbackToastProvider } from "./components/feedback-toast";
import { DriveVisitReporter } from "./drives/drive-visit-reporter";
import { AppearanceProvider } from "./appearance/appearance";
import { usePianoDisplay } from "./piano/use-piano-display";
import { PlaybackGate } from "./playback/playback-gate";
import { ConnectionControl, ConnectionHelpProvider } from "./connection/connection-control";
import { reloadAfterJoin } from "./connection/connection";
import { InstallProvider } from "./install/install-provider";
import { LogoutProvider } from "./auth/logout";
import { NavigationProvider } from "./navigation/navigation";
import { OrdinaryPage } from "./components/ordinary-page";
import { PreloadedRoute, RouteContent } from "./components/route-content";
import { TaskHeader } from "./components/task-header";
import { lazy, useLayoutEffect, useState } from "react";
import { createBrowserRouter, RouterProvider, Outlet, Route, Routes, useLocation, useMatch, useParams } from "react-router-dom";
import { useMessages } from "../i18n";
import { appLaunchPath } from "./pwa-navigation";
import { isPublicJoinPage } from "../shared/app-shell-permissions";

import { AppFooter } from "./components/app-footer";
import { ReloadPrompt } from "./components/reload-prompt";
import { markRouteTransitionMilestones } from "./performance/loading-performance";
import { LocalIdentityObserver } from "./platform/local-identity-observer";
import { readerRoute } from "./reader/reader-runtime";
import { HomePage } from "./routes/home-page";
import { NotFoundPage } from "./routes/not-found-page";
import { ProductIntroPage } from "./routes/product-intro-page";

import DriveEntryPage from "./drive-entry/drive-entry-page";
import DriveHomePage from "./drive-entry/drive-home-page";
import WorkspacePage from "./routes/workspace-page";
import DriveManagementPage, { MembershipManagementPage, SharedLayerManagementPage } from "./routes/drive-management-route";
import { libraryRoute } from "./score-library/library-route";

const AdminPage = lazy(() => import('./admin/admin-page'));
const InstallPage = lazy(() => import("./install/install-page"));
const HelpPage = lazy(() => import("./routes/help-page"));
const AboutPage = lazy(() => import("./routes/about-page"));
const AppearancePage = lazy(() => import("./routes/appearance-page"));
const SightSingingPage = lazy(() => import("./sight-singing/sight-singing-page"));
const PitchMonitorPage = lazy(() => import("./pitch-monitor/pitch-monitor-page"));
const MusicGlossaryPage = lazy(() => import("./music-glossary/music-glossary-page"));
const MetronomePage = lazy(() => import("./metronome/metronome-page"));
const TranscriptionPage = lazy(() => import("./transcription/transcription-page"));
const PianoPage = lazy(() => import("./piano/piano-page"));
const PersonalSettingsPage = lazy(() => import("./routes/personal-settings-page"));
const LeaveDrivePage = lazy(() => import("./routes/leave-drive-page"));
const UserLifecyclePage = lazy(() => import("./routes/user-lifecycle-page"));
const AuthPage = lazy(() => import("./routes/auth-page"));
const DriveLayerPreferencesPage = lazy(
  () => import("./routes/drive-layer-preferences-page"),
);
const SharedLayerDetailsPage = lazy(
  () => import("./routes/shared-layer-details-page"),
);
const LocalStoragePage = lazy(() => import("./routes/local-storage-page"));
const PolicyPage = lazy(() => import("./routes/policy-pages"));
const MicrophoneGuide = lazy(() => import("./routes/microphone-guide"));
const PrivacyPage = lazy(() => import("./routes/privacy-page"));
const DiagnosticsPage = lazy(() => import("./diagnostics/diagnostics-page"));

// Keep the scoped preview alive between the settings list and its default detail.
function DriveInfoRoute({ index = false }: { index?: boolean }) {
  const { choirId } = useParams();
  return <RouteContent resetKey={choirId}><DriveManagementPage section="info" index={index} /></RouteContent>;
}

export function AppRoutes() {
  const pianoLink = usePianoDisplay();
  const t = useMessages("language");
  const location = useLocation();
  // Existing home-screen icons can still open /. Only a fresh installed launch runs startup there.
  const [rootEntryKey, setRootEntryKey] = useState<string | null>(() => location.pathname === "/" ? location.key : null);
  if (rootEntryKey !== null && location.pathname !== "/") setRootEntryKey(null);
  const legacyLaunch = rootEntryKey === location.key && location.state?.home !== true;
  return (
    <>
      <FeedbackToastProvider><ConnectionHelpProvider><NavigationProvider><LogoutProvider><InstallProvider><AppearanceProvider>
      <RouteScrollReset />
      <DriveVisitReporter />

        <Routes>
          <Route element={<OrdinaryPageLayout />}>
            <Route path="/admin" element={<RouteContent><AdminPage /></RouteContent>} />
            <Route path="/admin/releases" element={<RouteContent><AdminPage /></RouteContent>} />
            <Route path="/admin/reports" element={<RouteContent><AdminPage /></RouteContent>} />
            <Route path="/admin/reports/:reportId" element={<RouteContent><AdminPage /></RouteContent>} />
            <Route path="/admin/scores/:scoreId" element={<RouteContent><AdminPage /></RouteContent>} />
            <Route path="/" element={<RouteContent><HomePage legacyLaunch={legacyLaunch} /></RouteContent>} />
            <Route path={appLaunchPath} element={<RouteContent><HomePage startup /></RouteContent>} />
            <Route element={<WorkspaceConnectionLayout />}>
              <Route path="/user" element={<RouteContent><PersonalSettingsPage /></RouteContent>} />
              <Route path="/about" element={<RouteContent><AboutPage /></RouteContent>} />
              <Route path="/drives" element={<RouteContent><DriveEntryPage /></RouteContent>} />
              <Route path="/choirs/:choirId/drives" element={<RouteContent><DriveHomePage /></RouteContent>} />
              <Route path="/choirs/:choirId" element={<DriveFilesRoute />}>
                <Route index element={<></>} />
                <Route path="materials/:folderId?" element={<></>} />
              </Route>
              {["", "/choirs/:choirId"].flatMap(scope => (["tools", "mine"] as const).map(page => <Route
                key={`${scope}/${page}`} path={`${scope}/${page}`}
                element={<RouteContent><WorkspacePage page={page} pianoLink={pianoLink} /></RouteContent>} />))}
            </Route>
            {["", "/choirs/:choirId"].map(scope => <Route key={`${scope}/tools`} path={`${scope}/tools`}>
              <Route path="metronome" element={<RouteContent><MetronomePage /></RouteContent>} />
              <Route path="music-glossary" element={<RouteContent><MusicGlossaryPage /></RouteContent>} />
            </Route>)}
            {["", "/choirs/:choirId"].map(scope => <Route
              key={`${scope}/mine/product`} path={`${scope}/mine/product`} element={<ProductIntroPage />} />)}
            <Route path="/choirs/:choirId/storage" element={<RouteContent><LocalStoragePage /></RouteContent>} />
            <Route path="/choirs/:choirId/sight-singing" element={<RouteContent><SightSingingPage /></RouteContent>} />
            <Route path="/choirs/:choirId/rhythm" element={<RouteContent><SightSingingPage exerciseType="rhythm" /></RouteContent>} />
            <Route path="/choirs/:choirId/tools/transcription"
              element={<RouteContent showHeader={false}><TranscriptionPage /></RouteContent>} />
            <Route path="/choirs/:choirId/me" element={<RouteContent><LeaveDrivePage /></RouteContent>} />
            <Route path="/install" element={<RouteContent><InstallPage /></RouteContent>} />
            <Route path="/help/mic" element={<RouteContent showHeader={false}><MicrophoneGuide /></RouteContent>} />
            <Route path="/help" element={<RouteContent><HelpPage /></RouteContent>} />
            <Route path="/choirs/:choirId/settings" element={<DriveInfoRoute index />} />
            <Route path="/choirs/:choirId/settings/info" element={<DriveInfoRoute />} />
            {(["admission", "trash", "subscription"] as const).map(section => <Route key={section} path={`/choirs/:choirId/settings/${section}`} element={<RouteContent><DriveManagementPage section={section} /></RouteContent>} />)}
            <Route path="/appearance" element={<RouteContent><AppearancePage /></RouteContent>} />
            <Route path="/user/lifecycle" element={<RouteContent><UserLifecyclePage /></RouteContent>} />
            <Route path="/choirs/:choirId/memberships" element={<RouteContent><MembershipManagementPage /></RouteContent>} />
            <Route path="/login" element={<RouteContent><AuthPage /></RouteContent>} />
            {(["pricing", "terms", "refunds"] as const).map(kind => <Route key={kind} path={`/${kind}`} element={<RouteContent showHeader={false}><PolicyPage kind={kind} /></RouteContent>} />)}
            <Route path="/privacy" element={<div className="privacy-page">
              {/* Keep the return control mounted while the policy body suspends. */}
              <TaskHeader title={t("privacy")} backTo="/drives" />
              <RouteContent showHeader={false}><PrivacyPage /></RouteContent>
            </div>} />
            <Route path="/diagnostics" element={<RouteContent><DiagnosticsPage /></RouteContent>} />
            <Route
              path="/choirs/:choirId/preferences"
              element={<RouteContent><DriveLayerPreferencesPage /></RouteContent>}
            />
            <Route
              path="/choirs/:choirId/shared-layers"
              element={<RouteContent><SharedLayerManagementPage /></RouteContent>}
            />
            <Route
              path="/choirs/:choirId/shared-layers/:slot"
              element={<RouteContent><SharedLayerDetailsPage /></RouteContent>}
            />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
          {/* Only edge-to-edge views own their insets outside the ordinary layout. */}
          {["", "/choirs/:choirId"].map(scope => <Route key={scope} path={`${scope}/tools/pitch-monitor`}
            element={<RouteContent><PitchMonitorPage /></RouteContent>} />)}
          {["", "/choirs/:choirId"].map(scope => <Route key={`${scope}/piano`} path={`${scope}/tools/piano`}
            element={<RouteContent><PianoPage /></RouteContent>} />)}
          <Route
            path="/choirs/:choirId/scores/:scoreId"
            element={<PreloadedRoute key={location.pathname} route={readerRoute} />}
          />
        </Routes>
      <PlaybackGate /></AppearanceProvider></InstallProvider></LogoutProvider></NavigationProvider></ConnectionHelpProvider></FeedbackToastProvider>

    </>
  );
}

function WorkspaceConnectionLayout() {
  const materials = useMatch("/choirs/:choirId/materials/*");
  return <><Outlet />{!materials && <ConnectionControl />}</>;
}

function DriveFilesRoute() {
  const { choirId } = useParams();
  return <PreloadedRoute key={choirId} route={libraryRoute} resetKey={choirId} />;
}

function OrdinaryPageLayout() {
  const { pathname } = useLocation();
  const identity = useApplicationIdentity();
  const showPolicies = pathname === "/" && identity.onlineState === "signed-out" && !identity.localUserId;
  const showsFooter = ["/", appLaunchPath, "/drives"].includes(pathname);
  return <OrdinaryPage><Outlet />
    {showsFooter && <AppFooter showPolicies={showPolicies} />}
  </OrdinaryPage>;
}

function RouteScrollReset() {
  const { pathname } = useLocation();

  useLayoutEffect(() => {
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    markRouteTransitionMilestones();
  }, [pathname]);

  return null;
}

export function App() {
  const [router] = useState(() => createBrowserRouter([{ path: "*", element: <AppContent /> }]));
  return <RouterProvider router={router} />;
}

function AppContent() {
  // Permissions-Policy belongs to the document. After a join or cancellation,
  // load the destination with its own policy before rendering it.
  const location = useLocation();
  const [joinDocument] = useState(() => isPublicJoinPage(location));
  const leavingJoin = joinDocument && !isPublicJoinPage(location);
  useLayoutEffect(() => {
    if (leavingJoin) reloadAfterJoin();
  }, [leavingJoin]);
  if (leavingJoin) return null;

  return <>
    <LocalIdentityObserver />
    <AppRoutes />
    <ReloadPrompt />
  </>;
}
