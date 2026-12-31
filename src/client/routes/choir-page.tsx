import { useMaterialsView } from "../materials/use-materials-view";
import { useReturnState } from "../navigation/navigation-context";
import { FeedbackMessage } from "../components/feedback-message";
import { GoExpiryReminder } from "../drives/go-expiry-reminder";
import { useFeedbackMessage } from "../components/use-feedback-message";
import { connectionsEnabled } from "../connection/connection";
import { ConnectionHelp } from "../connection/connection-control";
import { useMessages } from "../../i18n";
import type { AttachmentRevealRequest } from "../score-library/attachments/use-attachment-reveal";
import { readerHref } from "../reader/reader-entry";
import { startPlayback, type PlaybackSource } from "../playback/playback-store";
import { DrivePreparation } from "../score-library/drive-preparation";
import { useLibraryAttachmentPresentation } from "../score-library/attachments/use-library-attachment-presentation";
import type { AttachmentChanged } from "../score-library/attachments/use-attachment-mutation";
import { AttachmentEntry } from "../score-library/attachments/attachment-entry";
import { LibraryTaskLoading } from "../score-library/library-task-dialog";
import { AttachmentCount, AttachmentPending, AttachmentRows, type AttachmentSelection } from "../score-library/attachments/attachment-list";
import { scoreDisplayName } from "../../shared/score-display-name";
import { hasManagement, type Operation } from "../../shared/drive-permissions";
import { BackButton } from "../navigation/back-button";
import { PreparedScoreLink } from "../score-library/prepared-score-link";
import { PdfFileIcon } from "../score-library/pdf-file-icon";
import { useNetworkStatus } from "../platform/use-network-status";
import { useRememberOpenedDrive } from "../score-library/last-drive";
import { presentationSessionId as resolvePresentationSessionId, useApplicationIdentity, type ApplicationIdentity } from "../auth/application-identity";
import { readAvailableOfflineSession } from "../auth/offline-session";
import { IdentityNotice } from "../auth/local-entry";
import { useLiveQuery } from "dexie-react-hooks";
import { FileUp, Paperclip, Pencil, Play, Share2, Trash2 } from "lucide-react";
import { FileRowMenu } from "../score-library/file-row-menu";
import { usePlaybackEntries } from "../playback/use-playback-entries";
import { ScorePlaybackIcon } from "../playback/score-playback-icon";
import { ScorePlaybackPicker } from "../playback/score-playback-picker";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import {
  Button,
  Form,
  Input,
  Label,

  MenuItem,
  TextField,
} from "react-aria-components";
import { Link, useParams, useNavigate, useLocation, useMatch } from "react-router-dom";

import type { ScoreSummary } from "../../shared/scores";
import { AppHeader } from "../components/app-header";
import {
  completeLoadingJourney,
  ensureLoadingJourney,
  isLoadingJourneyActive,
  startLoadingJourney,
} from "../performance/loading-performance";
import { rememberReaderScore } from "../reader/reader-score-cache";
import { classifyReaderOpen } from "../reader/reader-reopen-tracker";
import { scheduleReaderRuntimePreload } from "../reader/reader-runtime";
import { driveCacheOwnerKey, type DriveCacheOwnerKey } from "../score-library/drive-library-cache";
import { useDriveLibrary } from "../score-library/use-drive-library";
import {
  ScoreActionDialog,
  type ScoreAction,
  type ScoreActionSelection,
} from "../score-library/score-action-dialog";
import { formatBytes } from "../score-library/library-format";
import { UploadDialog } from "../score-library/upload-dialog";

import { DrivePage } from "../score-library/drive-page";
import { DriveHeader } from "../score-library/drive-header";
import { MaterialsSortControl, ScoreSortControl } from "../score-library/library-sort-control";
import { UploadFab } from "../score-library/upload-fab";
import type { LibrarySortDirection } from "../score-library/library-view-state";
import { PullToRefresh } from "../score-library/pull-to-refresh";
import { OfflineScoreControl } from "../score-library/offline-score-control";
import { MaterialsView } from "../materials/materials-page";
import { readMaterialsSort, rememberMaterialsSort, type MaterialsSort, type MaterialsSortPreference } from "../materials/materials-view-state";
import type { MaterialDirectory } from "../../shared/drive-materials";
import { LoadingStatus } from "../components/loading-status";


const Events = lazy(() => import("../events/events-page"));
const LibraryExportDialog = lazy(() => import("../score-library/library-export-dialog").then(module => ({ default: module.LibraryExportDialog })));

const JoinDriveDialog = lazy(() => import("../drives/join-drive-dialog").then(module => ({ default: module.JoinDriveDialog })));
const DriveSetup = lazy(() => import("../drives/drive-setup"));

export default function ChoirPage() {
  const { choirId = "" } = useParams();
  const identity = useApplicationIdentity();
  const cacheOwner = driveCacheOwnerKey(identity.localUserId, choirId);
  return <ChoirLibrary key={`${choirId}:${cacheOwner}`} choirId={choirId} identity={identity} cacheOwner={cacheOwner} />;
}

function ChoirLibrary({ choirId, identity, cacheOwner }: { choirId: string; identity: ApplicationIdentity; cacheOwner: DriveCacheOwnerKey }) {
  const [joiningGuest, setJoiningGuest] = useState(false);
  const [openedScoreId, setOpenedScoreId] = useReturnState<string | null>(`opened-score:${cacheOwner}:${choirId}`, null);
  const t = useMessages("library");
  const entry = useMessages("entry");
  const common = useMessages("common");
  const system = useMessages("system");
  const navigate = useNavigate(), location = useLocation();
  const events = useMatch("/choirs/:choirId/events/:eventId?");
  const materials = useMatch("/choirs/:choirId/materials/:folderId?");
  const folderId = materials?.params.folderId;
  const { session } = identity;
  // A remembered session scopes the mounted view; only authenticatedUserId grants authority.
  const [dialogSession, setDialogSession] = useState(session.data?.session?.id ?? null);
  const userId = identity.localUserId ?? undefined;
  const rememberedSession = useLiveQuery(() => userId ? readAvailableOfflineSession(userId).catch(() => null) : null, [userId]);
  const presentationSessionId = resolvePresentationSessionId(identity, dialogSession ?? rememberedSession?.sessionId ?? null);
  // Scope cached rows before exposing their controls on a cold visit.
  const restoringPresentation = Boolean(userId && !presentationSessionId && rememberedSession === undefined &&
    identity.onlineState !== "authenticated" && identity.onlineState !== "signed-out");
  const online = useNetworkStatus();
  const { library, snapshot } = useDriveLibrary(cacheOwner, choirId, Boolean(identity.authenticatedUserId),
    !identity.restoring && !restoringPresentation && (Boolean(userId) || identity.onlineState !== "checking"), presentationSessionId, !materials);
  const { access, view: { search }, scores: visibleScores, refreshMessage: searchMessage, joining: busy } = snapshot;
  const [materialSort, setMaterialSort] = useState(() => readMaterialsSort(cacheOwner, choirId));
  const materialsBlocked = identity.onlineState === "signed-out" || snapshot.reading.authority === "signed-out" ||
    (access.kind === "opened" && Boolean(access.retained || (!access.local && !access.isMember)));
  // Keep warmed folders across sibling routes only within this drive and session.
  const materialScope = materialsBlocked ? "blocked" : presentationSessionId;
  const materialCache = useMemo(() => ({ scope: materialScope, directories: new Map<string | undefined, MaterialDirectory>() }), [materialScope]);
  const materialViewKey = JSON.stringify([folderId, materialScope]);
  const materialVisitKey = JSON.stringify([location.state?.exitCheckpoint ?? location.key, materialViewKey]);
  const [materialReorderKey, setMaterialReorderKey] = useState<string | null>(null);
  const editingMaterialOrder = materialReorderKey === materialVisitKey;
  if (materialReorderKey !== null && !editingMaterialOrder) setMaterialReorderKey(null);
  const [openAdmissionDisplayName, setOpenAdmissionDisplayName] = useState("");
  const feedback = useFeedbackMessage();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useReturnState("drive-setup",
    location.state?.setupDocument === performance.timeOrigin && location.state?.setupOwner === userId);
  const [quotaBlocked, setQuotaBlocked] = useState(false);
  const [exportSelection, setExportSelection] = useState<{ score: ScoreSummary; sessionId: string | null; trigger: HTMLButtonElement | null } | null>(null);
  const [attachmentSelection, setAttachmentSelection] = useState<(AttachmentSelection & { sessionId: string | null }) | null>(null);
  const [playbackSelection, setPlaybackSelection] = useState<{ scoreId: string; sessionId: string | null; trigger: HTMLButtonElement | null } | null>(null);
  const fileDialogFocus = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const trigger = fileDialogFocus.current;
    if (playbackSelection || exportSelection || !trigger) return;
    // Wait for the dialog to release its focus scope before restoring the trigger.
    const frame = requestAnimationFrame(() => {
      fileDialogFocus.current = null;
      const doc = trigger.ownerDocument;
      if (trigger.isConnected && doc.activeElement === doc.body) trigger.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [playbackSelection, exportSelection]);
  const [materialActions, setMaterialActions] = useState<HTMLSpanElement | null>(null);
  const [materialDirectory, setMaterialDirectory] = useState<MaterialDirectory>();
  const inSetlist = materialDirectory?.ancestors.at(-1)?.isSetlist;
  const { search: materialSearch, setSearch: setMaterialSearch, remember: rememberMaterials } =
    useMaterialsView(cacheOwner, choirId, folderId, !!materials && !!materialDirectory && materialDirectory.ancestors.at(-1)?.id === folderId);
  const beforeScoreOpen = (score: ScoreSummary, scrollY = window.scrollY) => {
    setOpenedScoreId(score.id);
    startLoadingJourney("open-score", classifyReaderOpen(userId ?? "guest", choirId, score.id));
    if (materials) rememberMaterials(scrollY);
    else library.prepareScoreOpen(scrollY);
    rememberReaderScore(userId ?? "guest", score);
  };
  const playFromLibrary = (source: PlaybackSource) => {
    if (source.attachment.kind === "musicxml") {
      beforeScoreOpen(source.score);
      startPlayback({ ...source, fromLibrary: true });
      void navigate(readerHref({ choirId, scoreId: source.score.id, experience: source.experience === true }, location.search));
    } else startPlayback(source);
  };
  const selectAttachment = (selection: AttachmentSelection) => {
    if (selection.action === "open" && (selection.attachment?.kind === "musicxml" || selection.attachment?.kind === "audio")) {
      setAttachmentSelection(null);
      playFromLibrary({ attachment: selection.attachment, score: selection.score, choirId, ownerKey: cacheOwner, sessionId: identity.authenticatedSessionId, experience: "choir" in access && access.choir?.isPreviewEntry === true });
    } else setAttachmentSelection({ ...selection, sessionId: identity.authenticatedSessionId });
  };
  const definitiveSession = identity.onlineState === "authenticated" || identity.onlineState === "signed-out" ? identity.authenticatedSessionId : undefined;
  if (exportSelection && definitiveSession !== undefined && definitiveSession !== exportSelection.sessionId) setExportSelection(null);
  const attachmentSessionCurrent = attachmentSelection && (definitiveSession === undefined || definitiveSession === attachmentSelection.sessionId);
  if (attachmentSelection && definitiveSession !== undefined && definitiveSession !== attachmentSelection.sessionId) setAttachmentSelection(null);
  const [attachmentGeneration, setAttachmentGeneration] = useState(0);
  const [expandedScoreIds, setExpandedScoreIds] = useReturnState(`expanded-attachments:${cacheOwner}:${choirId}`, new Set<string>());
  const [expandedRows, setExpandedRows] = useReturnState(`reference-rows:${cacheOwner}:${choirId}`, new Map<string, string>());
  const [attachmentReveal, setAttachmentReveal] = useState<AttachmentRevealRequest>();
  const revealScope = `${choirId}:${cacheOwner}:${presentationSessionId}`;
  const finishAttachmentReveal = useCallback((request: AttachmentRevealRequest) => {
    setAttachmentReveal(current => current === request ? undefined : current);
  }, []);
  useEffect(() => {
    if (!attachmentReveal) return;
    const cancelAfterScroll = () => {
      if (Math.abs(window.scrollY - attachmentReveal.scrollY) >= 1) finishAttachmentReveal(attachmentReveal);
    };
    window.addEventListener("scroll", cancelAfterScroll, { passive: true });
    return () => window.removeEventListener("scroll", cancelAfterScroll);
  }, [attachmentReveal, finishAttachmentReveal]);
  const opened = access.kind === "opened" ? access : undefined;
  const loading = identity.restoring || access.kind === "loading";
  const member = Boolean(userId && opened && !materialsBlocked &&
    (opened.isMember || (opened.local && opened.rememberedMembership)));
  const writable = Boolean(member && online && identity.authenticatedUserId && opened?.isMember && !opened.local);
  const referenceIds = new Set(materialDirectory?.items.map(item => item.scoreId));
  const rowScores = materials && access.kind === "opened"
    ? access.result.scores.filter(score => referenceIds.has(score.id)) : visibleScores;
  const attachmentsEnabled = online && access.kind === "opened" && !access.local && !access.retained && (!materials || writable);
  const scoresWithAttachments = rowScores.filter(score => score.attachmentCount !== 0);
  const attachmentOwner = opened && !opened.retained ? cacheOwner : undefined;
  const attachments = useLibraryAttachmentPresentation(choirId, scoresWithAttachments, expandedScoreIds, attachmentsEnabled,
    `${cacheOwner}:${presentationSessionId ?? "guest"}:${attachmentGeneration}:${opened?.retained ? "revoked" : "accessible"}`, attachmentOwner);
  const playbackEntry = usePlaybackEntries(scoresWithAttachments, attachments.metadata, attachmentOwner, presentationSessionId, opened?.choir?.isPreviewEntry);
  const [scoreAction, setScoreAction] = useState<ScoreActionSelection | null>(null);
  const refresh = () => {
    // Authentication changes cause useDriveLibrary to acquire/reload the now
    // authorized resource. Never grant authority from a refetch result here.
    if (identity.onlineState === "unreachable" || identity.onlineState === "local-unavailable" || identity.onlineState === "checking") return identity.session.refetch();
    attachments.retry();
    return library.refresh();
  };
  const refreshAfterMutation = library.changed;
  const attachmentChanged: AttachmentChanged = async update => {
    if (!update) {
      setAttachmentGeneration(value => value + 1);
      await refreshAfterMutation();
      return;
    }
    const change = library.confirmAttachment(update.attachment, update.created);
    if (change) attachments.confirm(change.previous, change.score, update.attachment);
    void refreshAfterMutation();
  };
  const scrollFrame = useRef(0);
  useLayoutEffect(() => () => cancelAnimationFrame(scrollFrame.current), [location.key]);
  // Reset only for explicit list changes, after touch selection has focused the sort radio.
  const fromTop = <T,>(change: (value: T) => void) => (value: T) => {
    setAttachmentReveal(undefined);
    change(value);
    cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = requestAnimationFrame(() => { document.documentElement.scrollTop = 0; });
  };
  const updateSearch = fromTop(library.setSearch);

  const updateMaterialsPreference = (preference: MaterialsSortPreference) => {
    setMaterialSort(preference);
    rememberMaterialsSort(cacheOwner, choirId, preference);
  };
  const updateMaterialsSort = (sort: MaterialsSort) => updateMaterialsPreference({ ...materialSort, sort });
  const updateMaterialsDirection = (direction: LibrarySortDirection) => updateMaterialsPreference({
    ...materialSort, sortDirections: { ...materialSort.sortDirections, [materialSort.sort]: direction },
  });

  const attachmentDialog = attachmentSelection && attachmentSessionCurrent && (access.kind === "loading" || (access.kind === "opened" && !access.retained)) && <AttachmentEntry
        key={`${attachmentSelection.sessionId ?? "guest"}:${attachmentSelection.score.id}:${attachmentSelection.attachment?.id ?? attachmentSelection.action}`}
        selection={attachmentSelection} choirId={choirId} ownerKey={cacheOwner} canModify={access.kind === "opened" && access.result.permissions.capabilities.operations.operations.includes("modifyFiles")} writable={attachmentsEnabled}
        onClose={() => setAttachmentSelection(null)} onChanged={attachmentChanged} />;

  // Reset private task selections only at a definitive boundary; temporary
  // connection checks keep the same mounted form and its unsaved input.
  const sessionChanged = dialogSession !== presentationSessionId;
  if (sessionChanged) setDialogSession(presentationSessionId);
  if (sessionChanged || identity.onlineState === "signed-out" || (access.kind === "opened" && access.retained)) {
    if (uploadOpen) setUploadOpen(false);
    if (scoreAction) setScoreAction(null);
    if (attachmentSelection) setAttachmentSelection(null);
  }
  if (sessionChanged && playbackSelection) setPlaybackSelection(null);

  useRememberOpenedDrive(userId, choirId, access);

  useEffect(() => {
    if (!isLoadingJourneyActive("exit-score")) {
      ensureLoadingJourney("enter-drive", "direct");
    }
  }, []);

  useEffect(() => {
    if (access.kind !== "opened") return;
    const frame = window.requestAnimationFrame(() => {
      if (isLoadingJourneyActive("exit-score")) {
        completeLoadingJourney("exit-score", "drive-list-restored");
      } else {
        completeLoadingJourney("enter-drive", "drive-list-usable");
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [access]);

  useEffect(() => {
    if (access.kind !== "opened") return;
    return scheduleReaderRuntimePreload();
  }, [access.kind]);

  const openScoreAction = (score: ScoreSummary, action: ScoreAction) => {
    setScoreAction({ score, action });
    feedback.dismiss();
  };

  const headerActions = <Link className="header-action" to="/drives">{t("allDrives")}</Link>;

  if (!materials && access.kind === "join-required") {
    return (
      <div className="app-page">
        <ConnectionHelp />
        <AppHeader actions={headerActions} />
        <main className="page-shell compact-page access-page">
          <p className="eyebrow">{t("choirOpenAccess")}</p>
          <h1>{access.choir.name}</h1>
          <p className="hero__copy">{t("choirFillDisplayNameCloud")}</p>
          <Form className="entry-form" data-update-busy={openAdmissionDisplayName.trim() || busy ? "true" : undefined} onSubmit={(event) => { event.preventDefault(); void library.join(openAdmissionDisplayName); }}>
            <TextField
              isRequired
              value={openAdmissionDisplayName}
              onChange={setOpenAdmissionDisplayName}
              maxLength={40}
            >
              <Label>{t("displayName")}</Label>
              <Input autoComplete="nickname" placeholder={t("choirExampleXiaohua")} />
            </TextField>
            <Button type="submit" isDisabled={busy}>
              {busy ? t("choirJoining") : t("choirJoinEnter")}
            </Button>
          </Form>
          {snapshot.joinMessage ? <p role="alert">{snapshot.joinMessage}</p> : null}
        </main>
      </div>
    );
  }

  if (!materials && access.kind === "failed") {
    const reading = snapshot.reading.request === "pending";
    return <div className="app-page">
      <ConnectionHelp />
      <AppHeader actions={headerActions} />
      <main className="page-shell compact-page access-page">
        <h1>{t("driveOpenFailed")}</h1>
        <p role="alert">{snapshot.refreshMessage ?? t("driveLocalDirectoryUnreadable")}</p>
        <Button isDisabled={reading} onPress={() => void library.refresh()}>{t(reading ? "driveReading" : "driveRetryRead")}</Button>
      </main>
    </div>;
  }

  const header = <DriveHeader choirId={choirId} choirName={("choir" in access ? access.choir?.name : undefined) ?? t("drive")}
    showMaterials={Boolean(materials || opened?.isMember || opened?.rememberedMembership)} loading={loading || Boolean(materials && !member)}
    section={events ? "events" : materials ? "materials" : "scores"} search={materials ? materialSearch : search} onSearch={materials ? fromTop<string>(setMaterialSearch) : updateSearch}
    actions={materials && !folderId && <span className="material-root-actions" ref={setMaterialActions} />}
    sortControl={materials
      ? !inSetlist && <MaterialsSortControl view={materialSort} disabled={loading || !member || editingMaterialOrder}
          onSort={fromTop(updateMaterialsSort)} onDirection={fromTop(updateMaterialsDirection)} />
      : <ScoreSortControl view={snapshot.view} disabled={loading} onSort={fromTop(library.setSort)} onDirection={fromTop(library.setSortDirection)} />} />;
  const connectionHelp = <div className="drive-connection-help">
    <IdentityNotice identity={identity} showConnectionIssue />
    {!materials && searchMessage && <p>{searchMessage}<Button onPress={() => void refresh()}>{t("retry")}</Button></p>}
  </div>;
  if (access.kind !== "opened" || (materials && !member)) {
    return <><DrivePage choirId={choirId} insideFiles={Boolean(materials)} connectionHelp={connectionHelp} header={header}>
      {materials ? <main className="page-shell file-library">{loading ? <LoadingStatus page>{t("materials.loading")}</LoadingStatus>
        : <p role="status">{t(online ? "materials.membersOnly" : "materials.onlineOnly")}</p>}</main> : undefined}
    </DrivePage>{!materials && attachmentDialog}</>;
  }
  const { choir, result } = access;
  const capabilities = result.permissions.capabilities;
  const visibleCapabilities = access.local ? access.rememberedCapabilities ?? capabilities : capabilities;
  const visible = (operation: Operation) => visibleCapabilities.operations.operations.includes(operation);
  const can = (operation: Operation) => capabilities.operations.operations.includes(operation);
  const managementVisible = hasManagement(capabilities) || access.managementVisible;
  const localFilesOnly = Boolean(access.local);
  // Only a confirmed missing session for a remembered account warrants sign-in.
  // Guest and retained scores do not imply permission to download.
  const explainDownload = (reason?: string) => {
    if (!reason) {
      if (access.retained) reason = t("localLibraryNoOfflineCopyAvailable");
      else if (!online) reason = t("scoreDownloadOffline");
      else if (identity.onlineState === "checking") reason = entry("join.checkingIdentity");
      else if (identity.onlineState === "local-unavailable") reason = entry("identity.localUnavailable");
      else if (identity.onlineState === "signed-out" && userId && access.rememberedMembership && !choir.isPreviewEntry) reason = t("scoreDownloadLogin", { mine: common("mine"), account: common("account") });
      else if (identity.onlineState === "unreachable" && connectionsEnabled) reason = t("scoreDownloadConnection", { mine: common("mine"), routes: system("connectionControl.title") });
      else if (snapshot.reading.request === "pending") reason = t("scoreLinkConfirmingHowOpen");
      else reason = t("scoreOpenNetworkRetry");
    }
    feedback.setMessage(reason, { duration: 5000 });
  };
  // The install suggestion is device-local. Only a confirmed response can offer joining.
  const canJoinGuest = identity.authenticatedUserId && !access.local && !access.retained && !access.isMember && !choir.isPreviewEntry;
  const showPreparation = choir.isPreviewEntry || (!identity.restoring && !access.retained &&
    (access.local ? online && access.rememberedMembership && identity.onlineState !== "signed-out"
      : identity.onlineState === "authenticated" || identity.onlineState === "signed-out"));
  const openUpload = () => setUploadOpen(true);
  const storageRatio = result.storage.usedBytes / result.storage.limitBytes;
  const playbackScore = playbackSelection && result.scores.find(score => score.id === playbackSelection.scoreId);
  const playbackAvailability = access.retained ? "unavailable" : !online ? "offline"
    : identity.onlineState === "checking" || (access.local && identity.onlineState === "authenticated" && !searchMessage) ? "checking"
    : access.local ? "offline" : "online";
  const exportScore = exportSelection?.score;
  const closePlaybackPicker = () => {
    fileDialogFocus.current = playbackSelection?.trigger ?? null;
    setPlaybackSelection(null);
  };
  const closeExportDialog = () => {
    fileDialogFocus.current = exportSelection?.trigger ?? null;
    setExportSelection(null);
  };

  const playbackDialog = playbackScore && playbackSelection && <ScorePlaybackPicker
      key={`${playbackSelection.sessionId}:${playbackScore.id}`}
      source={{ score: playbackScore, choirId, ownerKey: cacheOwner, sessionId: playbackSelection.sessionId, experience: choir.isPreviewEntry === true }}
      directory={playbackEntry(playbackScore).directory}
      shared={attachments.refreshingFor(playbackScore.id) ? attachments.metadata : undefined}
      availability={playbackAvailability} canUpload={can("uploadFiles") && !access.retained}
      onClose={closePlaybackPicker} onChanged={attachmentChanged}
      onPlay={playFromLibrary} />;
  const scoreActions = (score: ScoreSummary, content?: ReactNode, rowId = score.id) => {
    const expanded = expandedScoreIds.has(score.id) && (!content || expandedRows.get(score.id) === rowId);
    const presentation = attachments.forScore(score);
    const entry = playbackEntry(score);
    const openPlayback = (trigger: HTMLButtonElement | null) =>
      setPlaybackSelection({ scoreId: score.id, sessionId: presentationSessionId, trigger });
    const name = scoreDisplayName(score.fileName);
    const openProps = {
      score, sessionId: identity.authenticatedSessionId, onUnavailable: explainDownload,
      experience: choir.isPreviewEntry === true, label: name, userId, choirId, scoreId: score.id, local: localFilesOnly,
      onOpen: (scrollY?: number) => beforeScoreOpen(score, scrollY),
    };
    const link = content && <PreparedScoreLink {...openProps} description={t("materials.kind.score")}>{content}</PreparedScoreLink>;
    const controls = <>
      <AttachmentCount score={score} count={presentation.count} rowId={rowId} expanded={expanded} disabled={false}
        onToggle={() => {
          const expanding = !expanded;
          if (content && expanding) setExpandedRows(current => new Map(current).set(score.id, rowId));
          setAttachmentReveal(expanding ? { scoreId: score.id, scope: revealScope, scrollY: window.scrollY } : undefined);
          setExpandedScoreIds(current => { const next = new Set(current); if (expanding) next.add(score.id); else next.delete(score.id); return next; });
        }} />
      <button type="button" className="file-row__play" aria-label={entry.label} aria-description={name + " · " + entry.hint} title={entry.hint}
        disabled={playbackAvailability === "unavailable" || score.choirId !== choirId}
        onClick={event => openPlayback(event.currentTarget)}>
        <ScorePlaybackIcon {...entry} />
      </button>
      <div className="file-row__offline"><OfflineScoreControl experience={choir.isPreviewEntry === true} score={score} authenticatedUserId={userId ?? null} authenticatedSessionId={identity.authenticatedSessionId} disabled={session.isPending || localFilesOnly} onUnavailable={explainDownload} onOnlineOpen={() => {
        beforeScoreOpen(score);
        void navigate(readerHref({ choirId, scoreId: score.id, experience: choir.isPreviewEntry === true }));
      }} /></div>
    </>;
    const rows = <div id={`score-attachments-${rowId}`} hidden={!expanded}>
      {/* Ready empty rows must also finish the explicit reveal request. */}
      {expanded && (presentation.count > 0 || presentation.status === "ready") && (presentation.status === "unavailable" ? <p className="attachment-pending attachment-help" role="status">{t("choirDeviceHasNotSaved")}</p>
        : presentation.status !== "ready" ? <AttachmentPending count={presentation.count} failed={presentation.status === "error"} retry={attachments.retry} />
        : <AttachmentRows revealRequest={attachmentReveal?.scoreId === score.id && attachmentReveal.scope === revealScope ? attachmentReveal : undefined} onRevealHandled={finishAttachmentReveal} available={attachmentsEnabled} score={score} choirId={choirId} rows={presentation.rows} canModify={can("modifyFiles")} canTrash={can("trashFiles")} onSelect={selectAttachment} />)}
    </div>;
    return { openProps, link, openPlayback, controls, rows };
  };

  if (events) {
    return <DrivePage choirId={choirId} insideFiles connectionHelp={connectionHelp} header={header}>
      {member && userId ? <Suspense fallback={<LoadingStatus page>{t("events.title")}</LoadingStatus>}>
        <Events key={revealScope} userId={userId} choirId={choirId} eventId={events.params.eventId} writable={writable} />
      </Suspense> : <main className="page-shell">{t("materials.membersOnly")}</main>}
    </DrivePage>;
  }
  if (materials && userId) {
    return <><DrivePage choirId={choirId} insideFiles connectionHelp={connectionHelp} header={editingMaterialOrder && inSetlist ? false : header}>
      <FeedbackMessage feedback={feedback} />
      <MaterialsView key={materialViewKey} rootActions={materialActions} sessionId={presentationSessionId}
        choirId={choirId} folderId={folderId} userId={userId} directories={materialCache.directories} search={materialSearch}
        sort={materialSort} reordering={editingMaterialOrder} onReorderingChange={active => setMaterialReorderKey(active ? materialVisitKey : null)}
        onManualOrderSaved={() => updateMaterialsSort("manual")}
        onFolderOpen={() => rememberMaterials()} onDirectoryChange={setMaterialDirectory} scoreActions={scoreActions}
        writable={writable} capabilities={capabilities} canArrangeSetlists={result.permissions.rehearsal?.canArrangeSetlists} scores={result.scores} />
    </DrivePage>
    {attachmentSelection && rowScores.some(score => score.id === attachmentSelection.score.id) && attachmentDialog}
    {playbackScore && referenceIds.has(playbackScore.id) && playbackDialog}</>;
  }

  return (
    <><DrivePage choirId={choirId} connectionHelp={connectionHelp} header={header}>
      <PullToRefresh key={`${cacheOwner}:${choirId}`} onRefresh={async () => {
        await refresh();
        if (library.getSnapshot().refreshMessage) throw new Error("drive_refresh_failed");
      }} disabled={!online}>
      <FeedbackMessage feedback={feedback} />
      {online && !access.local && !access.retained && !choir.isPreviewEntry && result.permissions.capabilities.isOwner &&
        identity.authenticatedUserId && <GoExpiryReminder choirId={choirId} userId={identity.authenticatedUserId} />}
      <main className="page-shell file-library">
        {access.retained && <p role="status">{t("choirCloudDiskCannotAccessed")}</p>}
        {joiningGuest && canJoinGuest && <Suspense fallback={null}>
          <JoinDriveDialog open identity={identity} admitted={{ choir, onJoined: refreshAfterMutation }}
            onClose={() => setJoiningGuest(false)} />
        </Suspense>}
        {showPreparation && <DrivePreparation
          onJoin={canJoinGuest ? () => setJoiningGuest(true) : undefined}
          joinChoirId={!access.local && !choir.isPreviewEntry && !(identity.authenticatedUserId && access.isMember) ? choirId : undefined} />}
        <section className="library-workspace" aria-label={t("score")} aria-busy={snapshot.reading.request === "pending"}>
          {search.trim() && <p className="visually-hidden" role="status">{t(localFilesOnly ? "localScoreSearchResultCount" : "scoreSearchResultCount", { count: visibleScores.length })}</p>}

          {can("uploadFiles") && (storageRatio >= 0.8 || quotaBlocked) ? (
            <p className="storage-warning" role="status">{t("driveStorageUsage", { used: formatBytes(result.storage.usedBytes), limit: formatBytes(result.storage.limitBytes) })}{" "}
              {quotaBlocked ? t("choirFollowUploadPromptsFree") : t("choirCloseUpperLimitPay")}
            </p>
          ) : null}

          {visibleScores.length > 0 ? (
            <section className="file-list" aria-label={t("choirPdfFile")}>
              {visibleScores.map((score) => {
                const { openProps, openPlayback, controls, rows } = scoreActions(score);
                return (
                <article className="score-file-group" data-returned-score={openedScoreId === score.id || undefined} key={score.id}
                  onAnimationEnd={event => {
                    if (event.target === event.currentTarget && event.animationName === "returned-score") {
                      setOpenedScoreId(current => current === score.id ? null : current);
                    }
                  }}>
                <ScoreFileRow {...openProps} description={t("choirFileSize", { fileSize: formatFileSize(score.currentVersion.sizeBytes) })}
                  disabledKeys={!online || access.local ? ["rename", "replace", "trash", "attachment-add"] : []}
                  onAction={(key, trigger) => {
                    if (key === "playback") openPlayback(trigger);
                    else if (key === "export") setExportSelection({ score, trigger, sessionId: presentationSessionId });
                    else if (key === "attachment-add") selectAttachment({ score, action: "add" });
                    else openScoreAction(score, key as ScoreAction);
                  }} menu={<>
                    <MenuItem id="playback"><Play aria-hidden="true" />{t("playScore")}</MenuItem>
                    <MenuItem id="export"><Share2 aria-hidden="true" />{t("share")}</MenuItem>
                    {visible("uploadFiles") && <MenuItem id="attachment-add"><Paperclip aria-hidden="true" />{t("addAttachment")}</MenuItem>}
                    {managementVisible && <>
                      {visible("modifyFiles") && <MenuItem id="rename"><Pencil aria-hidden="true" />{t("rename")}</MenuItem>}
                      {visible("modifyFiles") && <MenuItem id="replace"><FileUp aria-hidden="true" />{t("replace")}</MenuItem>}
                      {visible("trashFiles") && <MenuItem id="trash"><Trash2 aria-hidden="true" />{t("moveToTrash")}</MenuItem>}
                    </>}
                  </>}>
                  {controls}
                </ScoreFileRow>
                {rows}
                </article>
              );
              })}
            </section>
          ) : (
            <div className="library-empty-state">{access.retained && <BackButton className="secondary-link" to="/drives">{t("allDrives")}</BackButton>}{search.trim() ? <><p>{t("scoreSearchNoMatch", { search })}</p><Button className="secondary-button" onPress={() => updateSearch("")}>{t("choirClearSearch")}</Button></> : <><p>{access.retained ? t("choirThereNoReservedCopies") : access.local ? t("choirDirectoryMusicScoreCloud") : t("choirCloudDiskDoesNot")}</p><p>{can("uploadFiles") ? t("choirUploadFirstPdfStart") : access.isMember ? t("choirAfterMembersUploadPermission") : t("choirThereCurrentlyNoSheet")}</p>{can("uploadFiles") && <Button className="secondary-button" onPress={openUpload}>{t("choirUploadFirstPdf")}</Button>}</>}</div>
          )}
        </section>
      </main>
      </PullToRefresh>

      {exportScore && <Suspense fallback={<LibraryTaskLoading title={t("sharePdf")} size="tall" onClose={closeExportDialog} />}><LibraryExportDialog key={`${exportScore.id}:${userId}`} score={exportScore} experience={choir.isPreviewEntry === true} localUserId={userId ?? null} authenticatedUserId={identity.authenticatedUserId} onClose={closeExportDialog} /></Suspense>}
      {setupOpen && writable && !access.retained && capabilities.isOwner && identity.authenticatedUserId &&
        can("configureLayers") && can("manageInvites") && choir.guestAdmissionMode === "invite" &&
        <Suspense fallback={null}><DriveSetup key={`${choirId}:${identity.authenticatedUserId}`} choirId={choirId} choirName={choir.name}
          userId={identity.authenticatedUserId} onClose={() => setSetupOpen(false)} /></Suspense>}
      {visible("uploadFiles") && <UploadFab disabled={!online || Boolean(access.local)} onPress={openUpload} />}


      {userId && !access.retained && visible("uploadFiles") ? <UploadDialog writable={online && !access.local && can("uploadFiles")} storage={result.storage}
        key={`upload:${choirId}:${userId}:${presentationSessionId}`}
        choirId={choirId} ownerUserId={userId}
        isOpen={uploadOpen}
        onOpenChange={setUploadOpen}
        onComplete={async () => {
          await refreshAfterMutation();
          await library.whenSettled();
          if (library.getSnapshot().refreshMessage) throw new Error("drive_refresh_failed");
        }}
        onUploaded={() => feedback.setMessage(t("useUploadQueueUploadCompleted"), { duration: 5000 })}
        onQuotaChange={setQuotaBlocked}
      /> : null}
      {scoreAction && !access.retained && visible(scoreAction.action === "trash" ? "trashFiles" : "modifyFiles") ? (
        <ScoreActionDialog ownerUserId={userId} writable={online && !access.local && can(scoreAction.action === "trash" ? "trashFiles" : "modifyFiles")} library={library} canPurge={result.permissions.capabilities.isOwner}
          key={`${presentationSessionId}:${scoreAction.score.id}:${scoreAction.action}`}
          choirId={choirId}
          selection={scoreAction}
          onClose={() => setScoreAction(null)}
          onComplete={(nextMessage) => {
            setScoreAction(null);
            feedback.setMessage(nextMessage, { duration: 5000 });
          }}
        />
      ) : null}
    </DrivePage>{attachmentDialog}
    {playbackDialog}</>
  );
}

function ScoreFileRow({ label, menu, disabledKeys, onAction, children, ...openProps }: Omit<ComponentProps<typeof PreparedScoreLink>, "children" | "onLongPress"> &
  Pick<ComponentProps<typeof FileRowMenu>, "disabledKeys" | "onAction"> & { menu: ReactNode; children: ReactNode }) {
  const t = useMessages("library");
  return <div className="file-row">
    <FileRowMenu label={t("choirMoreOperations", { name: label })} menuLabel={t("choirOperation", { name: label })}
      items={menu} disabledKeys={disabledKeys} onAction={onAction}>
      {openMenu => <>
        <PreparedScoreLink {...openProps} label={label} onLongPress={openMenu}>
          {(opening, percent) => <>
            <PdfFileIcon opening={opening && percent === null} />
            <span className="file-row__info">
              <span className="file-row__name" title={label}>{label}</span>
              <span className="file-row__size">
                {opening ? t(percent !== null ? "scoreDownloading" : "scoreOpening") : formatFileSize(openProps.score.currentVersion.sizeBytes)}
              </span>
            </span>
          </>}
        </PreparedScoreLink>
        {children}
      </>}
    </FileRowMenu>
  </div>;
}

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}
