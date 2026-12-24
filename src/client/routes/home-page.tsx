import { isShareFallback } from "../sight-singing/received-link";
import { PracticeLinkField } from "../drive-entry/practice-link-field";
import { useMessages } from "../../i18n";
import { useDriveInvitation } from "../drives/use-drive-invitation";
import { JoinDrivePanel } from "../drives/join-drive-dialog";
import { FeedbackMessage } from "../components/feedback-message";
import { useFeedbackMessage } from "../components/use-feedback-message";
import { createDriveHref, loginHref } from "../auth/login-return";
import { useApplicationIdentity } from "../auth/application-identity";
import { StartupEntry } from "../auth/startup-entry";
import type { ApplicationIdentity } from "../auth/application-identity";
import { useEffect, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";

import type { ChoirSummary } from "../../shared/choirs";
import "./home-features.css";
import {
  clearPreviewGuestSession,
  loadPreviewChoir,
} from "../auth/preview-guest-session";
import { AppFooter } from "../components/app-footer";
import { AppHeader } from "../components/app-header";
import { startLoadingJourney } from "../performance/loading-performance";
import "../drive-entry/drive-entry.css";
import {
  driveCacheOwnerKey,
  rememberDriveSummary,
} from "../score-library/drive-library-cache";


export function HomePage() {
  const identity = useApplicationIdentity();
  const location = useLocation();
  const { invitation, finishInvitation } = useDriveInvitation();
  const t = useMessages("entry");
  const params = new URLSearchParams(location.search);
  const inviteEntry = params.get("join") === "1" || Boolean(invitation.link && location.hash);
  const session = identity.session;
  const userId = session.data?.user.id;
  useEffect(() => {
    if (!inviteEntry && !session.isPending && userId) void clearPreviewGuestSession();
  }, [inviteEntry, session.isPending, userId]);
  if (!inviteEntry && invitation.link) finishInvitation();
  // Explicit admission owns its lifetime even when it replaces the local owner.
  const owner = !invitation.link
    ? identity.localUserId : identity.session.data?.user.id;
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
  // An explicit paste request takes priority over reopening the last file list.
  if (isShareFallback(location.search)) {
    return identity.localUserId
      ? <Navigate to={"/drives" + location.search} replace />
      : <><HomeContent identity={identity} />{footer}</>;
  }
  return <StartupEntry key={owner ?? "guest"} identity={identity} entry="app">
    <HomeContent identity={identity} />{footer}
  </StartupEntry>;
}

function HomeContent({ identity }: { identity: ApplicationIdentity }) {
  const { session } = identity;
  const t = useMessages("entry");
  const navigate = useNavigate();
  const [previewChoir, setPreviewChoir] = useState<ChoirSummary | null>();
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const previewFeedback = useFeedbackMessage();
  const { setMessage: setPreviewMessage, dismiss: dismissPreviewMessage } = previewFeedback;
  const openPreviewOnLoad = useRef(false);
  const hasDriveIdentity = Boolean(identity.authenticatedUserId || identity.localUserId);
  const userId = session.data?.user.id;
  useEffect(() => {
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
  }, [previewAttempt, userId, navigate, setPreviewMessage]);

  const previewAction = previewChoir ? (
    <Link className={hasDriveIdentity ? "hero-text-link" : "secondary-button"} to={`/choirs/${previewChoir.id}`}
      onClick={() => startLoadingJourney("enter-drive", "warm")}>
      {t("home.preview")}
    </Link>
  ) : !hasDriveIdentity && (
    <Button className="secondary-button" isPending={previewChoir === undefined} onPress={() => {
      dismissPreviewMessage();
      openPreviewOnLoad.current = true;
      setPreviewChoir(undefined);
      setPreviewAttempt(attempt => attempt + 1);
    }}>
      {t("home.preview")}
    </Button>
  );

  const content = (
    <div className="app-page drive-entry-page startup-entry">
      <AppHeader actions={<Link className="header-action" to="/login">{t("drive.login")}</Link>} />
      <main className="drive-entry-main">
        <section className="drive-entry-welcome" aria-labelledby="app-entry-title">
          <h1 id="app-entry-title">{t("home.appWelcome")}</h1>
          <PracticeLinkField />
          <div className="installed-entry-actions">
            {/* The join page needs its own document-scoped camera policy. */}
            <Link className="primary-button" to="/?join=1" reloadDocument>{t("drive.join")}</Link>
            {previewAction}
            <Link className="hero-text-link" to={loginHref(createDriveHref)}>{t("home.create")}</Link>
          </div>
        </section>
      </main>
    </div>
  );
  return <>
    {content}
    <FeedbackMessage feedback={{ ...previewFeedback, message: previewFeedback.message ? t("home.previewUnavailable") : null }} />
  </>;
}
