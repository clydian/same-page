import { finishLaunch } from "../diagnostics/quality";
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
import { LanguageSelect } from "../components/language-select";
import { InstallButton } from "../install/install-entry";
import screens from "../assets/home/choir-devices.webp";
import { Menu as MenuIcon } from "lucide-react";
import { MenuTrigger, Popover, MenuItem } from "react-aria-components";
import { Menu } from "../navigation/overlays";
import { HomeFeatures } from "./home-features";
import "./home-features.css";
import "./marketing-home.css";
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
  const legacyAppLaunch = useInstall()?.legacyAppLaunch === true;
  const startupIntent = (startup || (legacyLaunch && legacyAppLaunch)) && !location.search && !location.hash;
  useEffect(() => { if (!startupIntent) finishLaunch("site"); }, [startupIntent]);
  const inviteEntry = new URLSearchParams(location.search).get("join") === "1" || Boolean(invitation.link && location.hash);
  const session = identity.session;
  const userId = session.data?.user.id;
  useEffect(() => {
    if (!inviteEntry && !session.isPending && userId) void clearPreviewGuestSession();
  }, [inviteEntry, session.isPending, userId]);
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
  const home = <HomeContent key={owner ?? "guest"} identity={identity} startup={startupIntent} />;
  // Restoring a drive never needs the public preview catalog.
  return startupIntent ? <StartupEntry key={owner ?? "guest"} identity={identity}>{home}</StartupEntry> : home;
}

function HomeContent({ identity, startup }: { identity: ApplicationIdentity; startup: boolean }) {
  const { session } = identity;
  const t = useMessages("entry");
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
            {/* The join page needs its own document-scoped camera policy. */}
            <Link className="primary-button" to="/?join=1" reloadDocument>{t("drive.join")}</Link>
            {previewAction}
            <Link className="hero-text-link" to={loginHref(createDriveHref)}>{t("home.create")}</Link>
          </div>
        </section>
      </main>
    </div>
  ) : (
    <MarketingHome session={session} hasDriveIdentity={hasDriveIdentity} previewAction={previewAction} />
  );
  return <>
    {content}
    <FeedbackMessage feedback={{ ...previewFeedback, message: previewFeedback.message ? t("home.previewUnavailable") : null }} />
  </>;
}

// This child only mounts once StartupEntry has chosen the homepage.
function MarketingHome({ session, hasDriveIdentity, previewAction }: {
  session: ApplicationIdentity["session"];
  hasDriveIdentity: boolean;
  previewAction: ReactNode;
}) {
  const t = useMessages("entry");
  const { pathname } = useLocation();
  const install = useInstall();
  const content = useProductIntro();
  const common = useMessages("common");
  const system = useMessages("system");
  const intro = useMessages("public-intro");
  const navigate = useNavigate();
  const links = [
    { path: "/pricing", name: common("pricing") },
    ...(!install?.hidden ? [{ path: "/install", name: system("installEntry.install") }] : []),
  ];
  return (
    <div className="marketing-page" data-public-home={pathname === "/" && !install?.legacyAppLaunch ? "" : undefined}>
      <AppHeader
        actions={<>
          {links.map(link => <Link className="home-link" key={link.path} to={link.path}>{link.name}</Link>)}
          <LanguageSelect />
          {!session.data?.user && !session.isPending && <Link className="home-login" to="/login">{t("drive.login")}</Link>}
          <MenuTrigger>
            <Button className="home-menu" aria-label={common("mainNavigation")}><MenuIcon size={21} /></Button>
            <Popover placement="bottom end" className="file-menu-popover">
              <Menu onAction={path => void navigate(String(path))}>
                {links.map(link => <MenuItem key={link.path} id={link.path}>{link.name}</MenuItem>)}
              </Menu>
            </Popover>
          </MenuTrigger>
        </>}
      />

      <main className="marketing-content">
        <section className="marketing-hero" aria-labelledby="page-title">
          <div className="marketing-hero__content">
            <h1 id="page-title">{content.title}</h1>
            <p className="hero-description">{content.summary}</p>
            <div className="hero-actions">
              {hasDriveIdentity ? <>
                <Link className="primary-button hero-cta" to="/drives">{t("home.myDrives")}</Link>
                {previewAction}
              </> : (
                <Link className="primary-button hero-cta" to={loginHref(createDriveHref)}>{t("drive.create")}</Link>
              )}
            </div>
          </div>
          <img className="home-screens" src={screens} width={2520} height={1440} alt={content.overview.alt} fetchPriority="high" />
        </section>
        <HomeFeatures content={content} />
        {install && !install.hidden && <section className="home-install" aria-labelledby="home-install-title">
          <h2 id="home-install-title">{intro("home.closing")}</h2>
          <InstallButton className="primary-button" />
        </section>}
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
