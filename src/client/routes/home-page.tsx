import { useMessages } from "../../i18n";
import { useDriveInvitation } from "../drives/use-drive-invitation";
import { JoinDrivePanel } from "../drives/join-drive-dialog";
import { FeedbackMessage } from "../components/feedback-message";
import { useFeedbackMessage } from "../components/use-feedback-message";
import { useInstall } from "../install/install-context";
import { createDriveHref, loginHref } from "../auth/login-return";
import { useApplicationIdentity } from "../auth/application-identity";
import { rememberStartup } from "../diagnostics/startup";
import { StartupEntry } from "../auth/startup-entry";
import type { ApplicationIdentity } from "../auth/application-identity";
import { diagnosticFetch } from "../diagnostics/diagnostics";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
import { assetUrl } from "../../shared/asset-url";
import { Menu as MenuIcon, Share, SquarePlus, X } from "lucide-react";
import { MenuTrigger, Popover, MenuItem } from "react-aria-components";
import { Menu } from "../navigation/overlays";
import { HomeFeatures } from "./home-features";
import "./home-features.css";
import "./marketing-home.css";
import {
  clearPreviewGuestSession,
} from "../auth/preview-guest-session";
import { AppFooter } from "../components/app-footer";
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
  const install = useInstall();
  const mode = install?.launchMode ?? "browser";
  const params = new URLSearchParams(location.search);
  const inviteEntry = params.get("join") === "1" || Boolean(invitation.link && location.hash);
  // /app always belongs to the app. Only a fresh installed root can be an old
  // icon. Desktop browser fullscreen, explicit home visits and logout stay public.
  const startupIntent = startup || (legacyLaunch && install?.legacyAppLaunch === true && params.get("signedOut") !== "1");
  const session = identity.session;
  const userId = session.data?.user.id;
  useEffect(() => {
    if (!inviteEntry && !session.isPending && userId) void clearPreviewGuestSession();
  }, [inviteEntry, session.isPending, userId]);
  useEffect(() => {
    if (legacyLaunch && !startupIntent && !inviteEntry) rememberStartup({
      entry: "public-root", mode, identity: identity.onlineState, localOwner: !!identity.localUserId, outcome: "public",
    });
  }, [legacyLaunch, startupIntent, inviteEntry, mode, identity.onlineState, identity.localUserId]);
  if (!inviteEntry && invitation.link) finishInvitation();
  // Explicit admission owns its lifetime even when it replaces the local owner.
  const owner = startupIntent && !invitation.link
    ? identity.localUserId : identity.session.data?.user.id;
  // Keep the website footer with the public and admission screens. A launch
  // URL can also render a workspace, including while recovery is pending.
  const footer = <AppFooter showPolicies={location.pathname === "/" && identity.onlineState === "signed-out" && !identity.localUserId} />;
  if (inviteEntry) {
    return <><div className="app-page drive-entry-page startup-entry">
      <AppHeader />
      <main className="drive-entry-main">
        <section className="drive-entry-welcome" aria-labelledby="invite-entry-title">
          <h1 id="invite-entry-title">{t("drive.join")}</h1>
          {!invitation.link?.code && <p className="drive-entry-copy">{t("join.cardCodeHint")}</p>}
          <JoinDrivePanel key={`${owner ?? "guest"}:${invitation.version}`} identity={identity} invitation={invitation.link} onClose={finishInvitation} focused />
        </section>
      </main>
    </div>{footer}</>;
  }
  if (!startupIntent) return <><HomeContent key={owner ?? "guest"} identity={identity} appEntry={false} />{footer}</>;
  return <StartupEntry key={owner ?? "guest"} identity={identity} entry={startup ? "app" : "legacy-root"}>
    <HomeContent identity={identity} appEntry />{footer}
  </StartupEntry>;
}

function HomeContent({ identity, appEntry }: { identity: ApplicationIdentity; appEntry: boolean }) {
  const { session } = identity;
  const t = useMessages("entry");
  const navigate = useNavigate();
  const [previewChoir, setPreviewChoir] = useState<ChoirSummary | null>();
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const previewFeedback = useFeedbackMessage();
  const { setMessage: setPreviewMessage, dismiss: dismissPreviewMessage } = previewFeedback;
  const openPreviewOnLoad = useRef(false);
  const hasDriveIdentity = Boolean(identity.authenticatedUserId || identity.localUserId);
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

// Only an explicit public visit renders the marketing site.
function MarketingHome({ session, hasDriveIdentity, previewAction }: {
  session: ApplicationIdentity["session"];
  hasDriveIdentity: boolean;
  previewAction: ReactNode;
}) {
  const t = useMessages("entry");
  const { pathname, hash } = useLocation();
  const install = useInstall();
  const content = useProductIntro();
  const common = useMessages("common");
  const system = useMessages("system");
  const intro = useMessages("public-intro");
  const navigate = useNavigate();
  const links = [
    { path: "/pricing", name: common("pricing") },
    { path: "/#faq", name: system("installFaq.label") },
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
        {pathname === "/" && !hash && install?.promptInstall && (
          <aside className="home-install-offer" aria-label={system("installEntry.suggestion")}>
            <img src={assetUrl("icon-192.png")} alt="" width="40" height="40" />
            <span>{system("installEntry.rehearse")}</span>
            <Button className="primary-button" onPress={install.promptInstall}>{system("installEntry.install")}</Button>
            <Button className="icon-button" aria-label={system("installEntry.dismiss")} onPress={install.dismissSuggestion}>
              <X size={18} aria-hidden="true" />
            </Button>
          </aside>
        )}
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
        <InstallFaq />
        {install && !install.hidden && <section className="home-install" aria-labelledby="home-install-title">
          <h2 id="home-install-title">{intro("home.closing")}</h2>
          <InstallButton className="primary-button" />
        </section>}
      </main>

      {session.data?.user && <BottomNavigation />}

    </div>
  );
}

function InstallFaq() {
  const t = useMessages("system");
  const { hash, key } = useLocation();
  const section = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (hash !== "#faq") return;
    section.current?.focus({ preventScroll: true });
    section.current?.scrollIntoView();
  }, [hash, key]);

  return (
    <section id="faq" ref={section} tabIndex={-1} className="home-faq" aria-labelledby="faq-title">
      <div className="deck">
        <div className="deckhead">
          <strong>{t("installFaq.label")}</strong>
          <h2 id="faq-title">{t("installFaq.question")}</h2>
        </div>
        <h3>{t("installFaq.safari")}</h3>
        <p className="home-faq-actions">
          <span><Share size={19} aria-hidden="true" />{t("installSteps.share")}</span>
          <span aria-hidden="true">→</span>
          <span><SquarePlus size={19} aria-hidden="true" />{t("installSteps.homeScreen")}</span>
        </p>
        <p>{t("installSteps.confirmHelp")}</p>
        <p className="home-faq-icon">
          <img src={assetUrl("icon-192.png")} width="32" height="32" alt="" />
          {t("installSteps.confirm")}
        </p>
        <h3>{t("installFaq.other")}</h3>
        <p><strong>{t("installFaq.android")}</strong> {t("installSteps.installAndroidHelp")}</p>
        <p>{t("installFaq.androidNetwork")}</p>
        <p><strong>{t("installFaq.computer")}</strong> {t("installSteps.installDesktopHelp")}</p>
        <p className="home-faq-icon home-faq-note">
          <img src={assetUrl("icon-192.png")} width="32" height="32" alt="" />
          {t("installSteps.launch")}
        </p>
        <details>
          <summary>{t("installFaq.more")}</summary>
          <p>{t("installFaq.ios")}</p>
          <p>{t("installFaq.missing")}</p>
          <p>{t("installFaq.pwa")}</p>
          <p>{t("installFaq.apk")}</p>
        </details>
      </div>
    </section>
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
