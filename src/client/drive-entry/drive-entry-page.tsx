import { isShareFallback } from "../sight-singing/received-link";
import { PracticeLinkField } from "./practice-link-field";
import { useMessages } from "../../i18n";
import { Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "react-aria-components";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { useApplicationIdentity, type ApplicationIdentity } from "../auth/application-identity";
import { IdentityNotice } from "../auth/local-entry";
import { createDriveHref, loginHref } from "../auth/login-return";
import { AppFooter } from "../components/app-footer";
import { AppHeader } from "../components/app-header";
import { BottomNavigation } from "../components/bottom-navigation";
import { CreateDriveDialog } from "../drives/create-drive";
import { JoinDriveDialog, JoinDrivePanel } from "../drives/join-drive-dialog";
import { useDriveInvitation } from "../drives/use-drive-invitation";
import { InstallButton } from "../install/install-entry";
import { MembershipDirectoryList } from "../score-library/membership-list";
import { readLastDrive } from "../score-library/last-drive";
import { useMembershipDirectory } from "../score-library/use-membership-directory";
import { DriveRecovery } from "./drive-recovery";

export default function DriveEntryPage() {
  const identity = useApplicationIdentity();
  const { invitation, finishInvitation } = useDriveInvitation();
  // Preserve an explicit admission while it prepares a different local owner.
  const owner = invitation.link ? identity.session.data?.user.id : identity.localUserId;
  return <DriveEntryContent key={`${owner ?? "guest"}:${invitation.version}`} identity={identity} invitation={invitation.link} finishInvitation={finishInvitation} />;
}

function DriveEntryContent({ identity, invitation, finishInvitation }: {
  identity: ApplicationIdentity;
  invitation: ReturnType<typeof useDriveInvitation>["invitation"]["link"];
  finishInvitation(): void;
}) {
  const t = useMessages("entry");
  const location = useLocation();
  const [joinOpen, setJoinOpen] = useState(new URLSearchParams(location.search).get("join") === "1" || Boolean(invitation));
  const navigate = useNavigate();
  const createRequested = location.pathname + location.search === createDriveHref;
  const [createOpen, setCreateOpen] = useState(createRequested);
  const [manualEntry, setManualEntry] = useState(joinOpen || createOpen);
  const firstDriveReady = !identity.localUserId && !identity.restoring && identity.onlineState === "signed-out";
  const [firstDriveShown, setFirstDriveShown] = useState(firstDriveReady);
  if (firstDriveReady && !firstDriveShown) setFirstDriveShown(true);
  // A transient anonymous session recheck must not unmount the entered code.
  // The owner/invitation key above still resets this form on identity changes;
  // JoinDriveFlow continues to block admission while identity is pending.
  const userId = identity.authenticatedUserId;
  const create = userId
    ? <Button className="text-button" onPress={() => { setManualEntry(true); setCreateOpen(true); }}><Plus size={16} aria-hidden="true" />{t("drive.create")}</Button>
    : <Link className="text-button" to={loginHref(createDriveHref)}>{t("drive.loginToCreate")}</Link>;
  const disconnected = identity.onlineState === "unreachable";
  const retrySession = () => void identity.session.refetch().catch(() => undefined);
  const finishJoin = () => { finishInvitation(); setJoinOpen(false); };
  return <><div className="app-page drive-entry-page">
    <AppHeader actions={identity.session.data?.user ? <InstallButton className="header-action" /> : !disconnected && !identity.session.isPending && <Link className="header-action" to="/login">{t("drive.login")}</Link>} />
    <main className="drive-entry-main">
      <PracticeLinkField />
      <IdentityNotice identity={identity} />
      {identity.localUserId ? <MemberEntry identity={identity} userId={identity.localUserId} create={create} onJoin={() => { setManualEntry(true); setJoinOpen(true); }} admissionOpen={manualEntry || joinOpen || createOpen} />
        : firstDriveShown ? <FirstDrive identity={identity} create={create} />
        : identity.restoring || identity.onlineState === "checking" ? <p role="status">{t("drive.restoreLocal")}</p>
        : disconnected && <DriveRecovery identity={identity} retry={retrySession} />}
    </main>
    <JoinDriveDialog open={joinOpen} onClose={finishJoin} identity={identity} invitation={invitation} />
    {userId && <CreateDriveDialog userId={userId} open={createOpen} onOpenChange={open => {
      setCreateOpen(open);
      if (!open && createRequested) void navigate("/drives", { replace: true });
    }} />}
    {(identity.localUserId || disconnected) && <BottomNavigation active="home" />}
  </div>
    {(firstDriveShown || userId || invitation) && !disconnected && <AppFooter />}
  </>;
}

function MemberEntry({ identity, userId, create, onJoin, admissionOpen }: {
  identity: ApplicationIdentity; userId: string; create: ReactNode; onJoin(): void; admissionOpen: boolean;
}) {
  const t = useMessages("entry");
  const localOnly = !identity.authenticatedUserId;
  const membership = useMembershipDirectory(userId, localOnly);
  const location = useLocation();
  const [confirmedEmpty, setConfirmedEmpty] = useState(false);
  if (membership.knownEmpty && !localOnly && !confirmedEmpty) setConfirmedEmpty(true);
  // The admission form owns this visit once opened: a successful join can
  // refresh memberships before its controller finishes guest cleanup and navigation.
  // A restored empty snapshot alone cannot establish this state.
  if (confirmedEmpty && membership.directory.authority !== "signed-out" && membership.directory.authority !== "revoked") return <FirstDrive identity={identity} create={create} />;
  const lastDrive = readLastDrive(userId);
  const missingLastDrive = location.state?.missingLastDrive === true || Boolean(lastDrive && membership.directory.data !== null && !membership.rows.some(row => row.choir.id === lastDrive && !row.unavailable));
  const available = membership.rows.filter(row => !row.unavailable);
  const target = missingLastDrive ? null : available.find(row => row.choir.id === lastDrive) ?? (available.length === 1 ? available[0] : null);
  const share = isShareFallback(location.search);
  const openHome = share || location.state?.workspaceHome === true;
  if (target && !admissionOpen) return <Navigate to={`/choirs/${encodeURIComponent(target.choir.id)}${openHome ? "/drives" : ""}${share ? location.search : ""}`} replace />;
  const offlineEmpty = identity.onlineState === "unreachable" && (membership.knownEmpty || membership.localFailure);
  if (!admissionOpen && !membership.rows.length && (offlineEmpty || membership.failed)) {
    return <DriveRecovery identity={identity} localFailure={membership.localFailure}
      pending={membership.directory.request === "pending"}
      retry={() => void (localOnly ? identity.session.refetch() : membership.directory.refresh()).catch(() => undefined)} />;
  }
  return <section className="drive-entry-chooser" aria-labelledby="drive-entry-title">
    <h1 id="drive-entry-title">{t("drive.choose")}</h1>
    <p className="drive-entry-copy">{t("drive.chooseHint")}</p>
    {missingLastDrive && <p className="drive-entry-notice" role="status">{t("drive.lastUnavailable")}</p>}
    <MembershipDirectoryList membership={membership} localOnly={localOnly} openHome={openHome} replace />
    <div className="drive-entry-actions"><Button className="text-button" isDisabled={!identity.authenticatedUserId} onPress={onJoin}><Plus size={16} aria-hidden="true" />{t("drive.join")}</Button>{create}</div>
  </section>;
}

function FirstDrive({ identity, create }: { identity: ApplicationIdentity; create: ReactNode }) {
  const t = useMessages("entry");
  return <section className="drive-entry-welcome" aria-labelledby="drive-entry-title">
    <h1 id="drive-entry-title">{t("drive.first")}</h1>
    <p className="drive-entry-copy">{t("drive.firstHint")}</p>
    <JoinDrivePanel identity={identity} onClose={() => undefined} />
    <div className="drive-entry-create"><p>{t("drive.createPrompt")}</p>{create}</div>
  </section>;
}
