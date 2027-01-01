import { FeedbackToastProvider } from "./components/feedback-toast";
import { cancelScoreOpenings } from "./score-library/score-openings";
import { DriveVisitReporter } from "./drives/drive-visit-reporter";
import { AppearanceProvider } from "./appearance/appearance";
import { usePianoDisplay } from "./piano/use-piano-display";
import { PlaybackGate } from "./playback/playback-gate";
import { ConnectionControl, ConnectionHelpProvider } from "./connection/connection-control";
import { reloadAfterJoin } from "./connection/connection";
import { InstallProvider } from "./install/install-provider";
import { LogoutProvider } from "./auth/logout";
import { NavigationProvider } from "./navigation/navigation";
import { DrivePage } from "./score-library/drive-page";
import { OrdinaryPage } from "./components/ordinary-page";
import { PreloadedRoute, RouteContent, RouteFeedback } from "./components/route-content";
import { lazy, useEffect, useLayoutEffect, useState, type ComponentType } from "react";
import { createBrowserRouter, RouterProvider, Outlet, Route, Routes, useLocation, useMatch, useNavigationType, useParams } from "react-router-dom";

import { appLaunchPath } from "./pwa-navigation";
import { isPublicJoinPage } from "../shared/app-shell-permissions";

import { ReloadPrompt } from "./components/reload-prompt";
import { markRouteTransitionMilestones } from "./performance/loading-performance";
import { LocalIdentityObserver } from "./platform/local-identity-observer";
import { readerRoute } from "./reader/reader-runtime";
import { HomePage } from "./routes/home-page";
import { NotFoundPage } from "./routes/not-found-page";
import DriveHomePage from "./drive-entry/drive-home-page";
import WorkspacePage from "./routes/workspace-page";

import DriveManagementPage, { MembershipManagementPage, SharedLayerManagementPage } from "./routes/drive-management-route";
import { libraryRoute } from "./score-library/library-route";

// A failed import sticks to both React.lazy and the browser's module map.
// Only a new visit from the tools list can retry it in a fresh document.
// Keep the decision outside Suspense so a rejected first load never reloads.
function musicToolRoute(load: () => Promise<{ default: ComponentType }>) {
  let failed = false;
  const Page = lazy(() => load().catch(error => {
    failed = true;
    throw error;
  }));
  return function MusicToolRoute() {
    const navigation = useNavigationType();
    const [retry] = useState(() => failed && navigation === "PUSH" && navigator.onLine);
    useEffect(() => { if (retry) window.location.reload(); }, [retry]);
    return retry ? <RouteFeedback /> : <RouteContent><Page /></RouteContent>;
  };
}

const SchedulePage = lazy(() => import("./events/events-page"));
const DriveEntryPage = lazy(() => import("./drive-entry/drive-entry-page"));
const ProductIntroPage = lazy(() => import("./routes/product-intro-page").then(module => ({ default: module.ProductIntroPage })));
const AdminPage = lazy(() => import('./admin/admin-page'));
const InstallPage = lazy(() => import("./install/install-page"));
const AboutPage = lazy(() => import("./routes/about-page"));
const AppearancePage = lazy(() => import("./routes/appearance-page"));
const PublicPractice = lazy(() => import("./sight-singing/public-practice"));
const SightSingingPage = lazy(() => import("./sight-singing/sight-singing-page"));
const PitchMonitorRoute = musicToolRoute(() => import("./pitch-monitor/pitch-monitor-page"));
const MusicGlossaryRoute = musicToolRoute(() => import("./music-glossary/music-glossary-page"));
const MetronomeRoute = musicToolRoute(() => import("./metronome/metronome-page"));
const TranscriptionPage = lazy(() => import("./transcription/transcription-page"));
const PianoRoute = musicToolRoute(() => import("./piano/piano-page"));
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
const DiagnosticsPage = lazy(() => import("./diagnostics/diagnostics-page"));

// Keep the scoped preview alive between the settings list and its default detail.
function DriveInfoRoute({ index = false }: { index?: boolean }) {
  const { choirId } = useParams();
  return <RouteContent resetKey={choirId}><DriveManagementPage section="info" index={index} /></RouteContent>;
}

export function AppRoutes() {
  const choirId = useMatch("/choirs/:choirId/*")?.params.choirId;
  useLayoutEffect(() => {
    if (choirId) return () => cancelScoreOpenings(choirId);
  }, [choirId]);
  const pianoLink = usePianoDisplay();
  const location = useLocation();
  return (
    <>
      <ConnectionHelpProvider><NavigationProvider><LogoutProvider><InstallProvider><AppearanceProvider>
      <RouteScrollReset />
      <DriveVisitReporter />

        <Routes>
          <Route element={<OrdinaryPage><Outlet /></OrdinaryPage>}>
            <Route path="/admin" element={<RouteContent><AdminPage /></RouteContent>} />
            <Route path="/admin/releases" element={<RouteContent><AdminPage /></RouteContent>} />
            <Route path="/admin/reports" element={<RouteContent><AdminPage /></RouteContent>} />
            <Route path="/admin/reports/:reportId" element={<RouteContent><AdminPage /></RouteContent>} />
            <Route path="/admin/scores/:scoreId" element={<RouteContent><AdminPage /></RouteContent>} />
            <Route path="/" element={<RouteContent><HomePage /></RouteContent>} />
            <Route element={<WorkspaceConnectionLayout />}>
              <Route path="/user" element={<RouteContent><PersonalSettingsPage /></RouteContent>} />
              <Route path="/about" element={<RouteContent><AboutPage /></RouteContent>} />
              <Route path="/drives" element={<RouteContent><DriveEntryPage /></RouteContent>} />
              <Route path="/choirs/:choirId/drives" element={<RouteContent><DriveHomePage /></RouteContent>} />
              <Route path="/choirs/:choirId/events/:eventId?" element={<RouteContent resetKey="schedule"><SchedulePage /></RouteContent>} />
              <Route path="/choirs/:choirId" element={<DriveFilesRoute />}>
                <Route index element={<></>} />
                <Route path="materials/:folderId?" element={<></>} />
              </Route>
              {["", "/choirs/:choirId"].flatMap(scope => (["tools", "mine"] as const).map(page => <Route
                key={`${scope}/${page}`} path={`${scope}/${page}`}
                element={<RouteContent><WorkspacePage page={page} pianoLink={pianoLink} /></RouteContent>} />))}
            </Route>
            {["", "/choirs/:choirId"].map(scope => <Route key={`${scope}/tools`} path={`${scope}/tools`}>
              <Route path="metronome" element={<MetronomeRoute />} />
              <Route path="music-glossary" element={<MusicGlossaryRoute />} />
            </Route>)}
            {["", "/choirs/:choirId"].map(scope => <Route
              key={`${scope}/mine/product`} path={`${scope}/mine/product`} element={<RouteContent><ProductIntroPage /></RouteContent>} />)}
            <Route path="/choirs/:choirId/storage" element={<RouteContent><LocalStoragePage /></RouteContent>} />
            <Route path="/sight-singing" element={<RouteContent><PublicPractice /></RouteContent>} />
            <Route path="/choirs/:choirId/sight-singing" element={<RouteContent><SightSingingPage /></RouteContent>} />
            <Route path="/choirs/:choirId/rhythm" element={<RouteContent><SightSingingPage exerciseType="rhythm" /></RouteContent>} />
            <Route path="/choirs/:choirId/tools/transcription"
              element={<RouteContent showHeader={false}><TranscriptionPage /></RouteContent>} />
            <Route path="/choirs/:choirId/me" element={<RouteContent><LeaveDrivePage /></RouteContent>} />
            <Route path="/install" element={<RouteContent><InstallPage /></RouteContent>} />
            <Route path="/choirs/:choirId/settings" element={<DriveInfoRoute index />} />
            <Route path="/choirs/:choirId/settings/info" element={<DriveInfoRoute />} />
            {(["admission", "trash", "subscription"] as const).map(section => <Route key={section} path={`/choirs/:choirId/settings/${section}`} element={<RouteContent><DriveManagementPage section={section} /></RouteContent>} />)}
            <Route path="/appearance" element={<RouteContent><AppearancePage /></RouteContent>} />
            <Route path="/user/lifecycle" element={<RouteContent><UserLifecyclePage /></RouteContent>} />
            <Route path="/choirs/:choirId/memberships" element={<RouteContent><MembershipManagementPage /></RouteContent>} />
            <Route path="/login" element={<RouteContent><AuthPage /></RouteContent>} />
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
            element={<PitchMonitorRoute />} />)}
          {["", "/choirs/:choirId"].map(scope => <Route key={`${scope}/piano`} path={`${scope}/tools/piano`}
            element={<PianoRoute />} />)}
          <Route
            path="/choirs/:choirId/scores/:scoreId"
            element={<PreloadedRoute key={location.pathname} route={readerRoute} />}
          />
        </Routes>
      <PlaybackGate /></AppearanceProvider></InstallProvider></LogoutProvider></NavigationProvider></ConnectionHelpProvider>

    </>
  );
}

function WorkspaceConnectionLayout() {
  const materials = useMatch("/choirs/:choirId/materials/*");
  return <><Outlet />{!materials && <ConnectionControl />}</>;
}

function DriveFilesRoute() {
  const { choirId = "" } = useParams();
  return <DrivePage choirId={choirId}>
    <PreloadedRoute key={choirId} route={libraryRoute} resetKey={choirId} />
  </DrivePage>;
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
  const [router] = useState(() => createBrowserRouter([{ path: "*", element: <AppContent /> }], { basename: appLaunchPath }));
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

  return <FeedbackToastProvider>
    <LocalIdentityObserver />
    <AppRoutes />
    <ReloadPrompt />
  </FeedbackToastProvider>;
}
