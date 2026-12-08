import { useMessages } from "../../i18n";
import { useDriveInvitation } from "../drives/use-drive-invitation";
import { JoinDrivePanel } from "../drives/join-drive-dialog";
import { FeedbackMessage } from "../components/feedback-message";
import { useFeedbackMessage } from "../components/use-feedback-message";
import { useInstall } from "../install/install-context";
import { createDriveHref, loginHref } from "../auth/login-return";
import { useApplicationIdentity } from "../auth/application-identity";
import { StartupEntry } from "../auth/startup-entry";
import type { ApplicationIdentity } from "../auth/application-identity";
import { diagnosticFetch } from "../diagnostics/diagnostics";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "react-aria-components";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { BottomNavigation } from "../components/bottom-navigation";
import {
  previewChoirResponseSchema,
  type ChoirSummary,
} from "../../shared/choirs";
import { useProductIntro } from "../components/use-product-intro";
import { ProductIntroStatus } from "../components/product-feature-sections";
import { useNetworkStatus } from "../platform/use-network-status";
import { HomeFeatures, HomeFeatureOverview } from "./home-features";
import "./home-features.css";
import {
  clearPreviewGuestSession,
} from "../auth/preview-guest-session";
import { AppHeader } from "../components/app-header";
import { startLoadingJourney } from "../performance/loading-performance";
import "../drive-entry/drive-entry.css";
import {
  driveCacheOwnerKey,
  rememberDriveSummary,
} from "../score-library/drive-library-cache";


export function HomePage({ startup = false, legacyLaunch = false }: { startup?: boolean; legacyLaunch?: boolean }) {
  const identity = useApplicationIdentity();
  const location = useLocation();
  const { invitation, finishInvitation } = useDriveInvitation();
  const t = useMessages("entry");
  const installed = useInstall()?.runningInApp === true;
  const startupIntent = (startup || (legacyLaunch && installed)) && !location.search && !location.hash;
  const inviteEntry = new URLSearchParams(location.search).get("join") === "1" || Boolean(invitation.link && location.hash);
  if (!inviteEntry && invitation.link) finishInvitation();
  // Explicit admission owns its lifetime even when it replaces the local owner.
  const owner = startupIntent && !invitation.link
    ? identity.localUserId : identity.session.data?.user.id;
  if (inviteEntry) {
    return <div className="app-page drive-entry-page startup-entry">
      <AppHeader />
      <main className="drive-entry-main">
        <section className="drive-entry-welcome" aria-labelledby="invite-entry-title">
          <h1 id="invite-entry-title">{t("drive.join")}</h1>
          {!invitation.link?.code && <p className="drive-entry-copy">{t("join.cardCodeHint")}</p>}
          <JoinDrivePanel key={`${owner ?? "guest"}:${invitation.version}`} identity={identity} invitation={invitation.link} onClose={finishInvitation} focused />
        </section>
      </main>
    </div>;
  }
  return <HomeContent key={owner ?? "guest"} identity={identity} startup={startupIntent} />;
}

function HomeContent({ identity, startup }: { identity: ApplicationIdentity; startup: boolean }) {
  const { session } = identity;
  const t = useMessages("entry");
  const location = useLocation();
  const navigate = useNavigate();
  const [previewChoir, setPreviewChoir] = useState<ChoirSummary | null>();
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const previewFeedback = useFeedbackMessage();
  const { setMessage: setPreviewMessage, dismiss: dismissPreviewMessage } = previewFeedback;
  const openPreviewOnLoad = useRef(false);
  const hasDriveIdentity = Boolean(identity.authenticatedUserId || identity.localUserId);
  const appEntry = startup && !hasDriveIdentity;
  const showsPreview = appEntry || hasDriveIdentity;
  const userId = session.data?.user.id;
  useEffect(() => {
    if (!showsPreview) return;
    let active = true;
    void loadPreviewChoir().then((choir) => {
      if (!active) return;
      setPreviewChoir(choir);
      if (choir) {
        rememberDriveSummary(
          driveCacheOwnerKey(userId ?? null, choir.id),
          choir,
        );
      }
      if (!openPreviewOnLoad.current) return;
      openPreviewOnLoad.current = false;
      if (!choir) {
        setPreviewMessage("unavailable", { duration: 5000 });
        return;
      }
      startLoadingJourney("enter-drive", "warm");
      void navigate(`/choirs/${choir.id}`);
    });
    return () => {
      active = false;
    };
  }, [showsPreview, previewAttempt, userId, navigate, setPreviewMessage]);

  useEffect(() => {
    if (session.isPending || !userId) return;
    void clearPreviewGuestSession();
  }, [session.isPending, userId]);

  const previewAction = previewChoir ? (
    <Link className={hasDriveIdentity ? "hero-text-link" : appEntry ? "secondary-button" : "primary-button"} to={`/choirs/${previewChoir.id}`}
      onClick={() => startLoadingJourney("enter-drive", "warm")}>
      {t("home.preview")}
    </Link>
  ) : !hasDriveIdentity && (
    <Button className={appEntry ? "secondary-button" : "primary-button"} isPending={previewChoir === undefined} onPress={() => {
      dismissPreviewMessage();
      openPreviewOnLoad.current = true;
      setPreviewChoir(undefined);
      setPreviewAttempt(attempt => attempt + 1);
    }}>
      {t("home.preview")}
    </Button>
  );

  const content = appEntry ? (
    <div className="app-page drive-entry-page startup-entry">
      <AppHeader actions={<Link className="header-action" to="/login">{t("drive.login")}</Link>} />
      <main className="drive-entry-main">
        <section className="drive-entry-welcome" aria-labelledby="app-entry-title">
          <h1 id="app-entry-title">{t("home.appWelcome")}</h1>
          <div className="installed-entry-actions">
            <Link className="primary-button" to="/?join=1">{t("drive.join")}</Link>
            {previewAction}
            <Link className="hero-text-link" to={loginHref(createDriveHref)}>{t("home.create")}</Link>
          </div>
        </section>
      </main>
    </div>
  ) : (
    <MarketingHome session={session} hasDriveIdentity={hasDriveIdentity} previewAction={previewAction}
      refreshIntro={!startup && !new URLSearchParams(location.search).has("experience")
        && (!location.hash || /^#(?:home|features|feature-(?:notes|player|practice))$/.test(location.hash))} />
  );
  return <>
    {startup ? <StartupEntry identity={identity}>{content}</StartupEntry> : content}
    <FeedbackMessage feedback={{ ...previewFeedback, message: previewFeedback.message ? t("home.previewUnavailable") : null }} />
  </>;
}

// This child only mounts once StartupEntry has chosen the homepage.
function MarketingHome({ session, hasDriveIdentity, previewAction, refreshIntro }: {
  session: ApplicationIdentity["session"];
  hasDriveIdentity: boolean;
  previewAction: ReactNode;
  refreshIntro: boolean;
}) {
  const t = useMessages("entry");
  const { pathname } = useLocation();
  const runningInApp = useInstall()?.runningInApp;
  const { content, pending, retry } = useProductIntro(refreshIntro);
  const online = useNetworkStatus();
  const introUnavailableOffline = refreshIntro && !content && !online;
  return (
    <div className="marketing-page" data-public-home={pathname === "/" && !runningInApp ? "" : undefined}>
      <AppHeader
        actions={
          introUnavailableOffline || session.data?.user || session.isPending ? null : (
            <Link className="header-action header-action--primary" to="/login">
              {t("drive.login")}
            </Link>
          )
        }
      />

      <main className="marketing-content">
        <section className={content ? "marketing-hero" : "marketing-hero marketing-hero--without-intro"} aria-labelledby="page-title">
          <div className="marketing-hero__content">
            <h1 id="page-title">{content?.title ?? t("about.product")}</h1>
            {content ? <div className="hero-description"><p>{content.summary}</p></div>
              : refreshIntro && <ProductIntroStatus pending={pending} retry={retry} />}
            {(!introUnavailableOffline || hasDriveIdentity) && <div className="hero-actions">
              {hasDriveIdentity ? <>
                <Link className="primary-button hero-cta" to="/drives">{t("home.myDrives")}</Link>
                {!introUnavailableOffline && previewAction}
              </> : (
                <Link className="primary-button hero-cta" to={loginHref(createDriveHref)}>{t("home.create")}</Link>
              )}
            </div>}
          </div>
          {content && <div className="marketing-hero__art">
            <HomeFeatureOverview content={content} />
          </div>}
        </section>
        {!introUnavailableOffline && <HomeFeatures content={content} />}
      </main>

      {session.data?.user && <BottomNavigation />}

    </div>
  );
}

async function loadPreviewChoir(): Promise<ChoirSummary | null> {
  try {
    const response = await diagnosticFetch("/api/guest/preview-choir");
    if (!response.ok) return null;
    return previewChoirResponseSchema.parse(await response.json()).choir;
  } catch {
    return null;
  }
}
