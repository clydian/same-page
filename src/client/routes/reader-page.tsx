import { recordAction } from "../performance/experience";
import { useFeedbackMessage } from "../components/use-feedback-message";
import { FeedbackMessage } from "../components/feedback-message";
import { useAppLocale, useMessages } from "../../i18n";
import { readerHref } from "../reader/reader-entry";
import { ReaderDisplayNotice } from '../reader/reader-display-notice';
import { GuestNoteDialog } from "../auth/guest-note-invitation";
import { ReaderPracticeLauncher } from "../playback/reader-practice-launcher";
import { usePdfFollow } from "../playback/use-pdf-follow";
import { ComparisonPdf } from "../playback/comparison-pdf";
import { playbackStore, playbackViewStore } from "../playback/playback-store";
import { ReaderToolButton } from "../reader/reader-tool-button";
import { AnnotationDock } from "../reader/annotation-dock";
import { useAnnotationDock } from "../reader/use-annotation-dock";
import { ReaderTools } from "../reader/reader-tools";
import { ReaderGuide } from "../reader/reader-guide";
import { ReaderLayerPanel } from "../reader/reader-layer-panel";
import { useReaderHint } from "../reader/use-reader-hint";
import { readerOpeningFacts, readerOpeningLabel } from "../reader/reader-opening";
import { FIT_ZOOM_TOLERANCE, MAX_READER_ZOOM } from "../reader/reader-zoom";
import { useCompactLayout } from "../platform/use-compact-layout";
import { useReaderFullscreen } from "../reader/use-reader-fullscreen";
import { clearGuestNotes, GUEST_NOTE_LAYER_ID } from "../annotations/guest-notes";
import { useReadingPreferenceProjection } from "../reader/reading-preference-intents";
import { loadPreviewChoir } from "../auth/preview-guest-session";
import { loginHref } from "../auth/login-return";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { useReturnState } from "../navigation/navigation-context";
import { useReaderSync } from "../reader/use-reader-sync";
import { syncReader } from "../reader/sync-reader";
import { useToolColor } from "../reader/use-tool-color";
import { offlinePreparationDescription } from "../offline/offline-score-status";
import { ExportDialog } from "../reader/export-dialog";
import { scoreDisplayName } from "../../shared/score-display-name";
import { BackButton } from "../navigation/back-button";
import { OrdinaryPage } from "../components/ordinary-page";
import { AppHeader } from "../components/app-header";
import { ReaderShell } from "../navigation/reader-loading";
import { useAppNavigation, useExitLayer } from "../navigation/navigation-context";
import { ReaderPresentationContext, useReaderPresentation } from "../reader/use-reader-presentation";
import "../reader/reader-ux.css";
import "../playback/practice-player.css";
import { useReaderSession } from "../reader/use-reader-session";
import {
  ArrowLeft, Check, Share, HardDrive, Ellipsis, Layers, Maximize2, Minus, Pencil, Plus, BookOpen,
  RefreshCw, Rows3, X, Maximize,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useCallback,
  lazy,
  useRef,
  useState,
  Suspense,
  useSyncExternalStore,
} from "react";
import {
  Button, Modal, ModalOverlay, Popover,
} from "react-aria-components";
import { Dialog } from "../navigation/overlays";
import { Link, useParams } from "react-router-dom";

import type { AnnotationLayerSummary } from "../../shared/annotations";
import type {
  AnnotationOverlayInteraction,
} from "../annotations/annotation-overlay";
import { useAnnotationEditor } from "../annotations/use-annotation-editor";
import type { AnnotationEditor } from "../annotations/annotation-editor";
import { presentationSessionId, useApplicationIdentity } from "../auth/application-identity";
import { IdentityNotice } from "../auth/local-entry";
import {
  ensureLoadingJourney,
  startLoadingJourney,
} from "../performance/loading-performance";
import { useReaderWorkspace } from "../reader/use-reader-workspace";
import { useOfflineScore } from "../offline/use-offline-score";
import { driveCacheOwnerKey } from "../score-library/drive-library-cache";
import { recordScoreOpened } from "../score-library/library-view-state";
import {
  type AnnotationPageProps,
  ContinuousLayout,
  PageLayout,
  PageNavigatorPanel,
} from "../reader/reader-layouts";
import {
  type ReaderLayout,
  useReaderPreferences,
} from "../reader/use-reader-preferences";
import { usePagedReader } from "../reader/use-paged-reader";
import { PausedNotesDialog } from "../reader/paused-notes-dialog";
import { ReaderConflictDialog } from "../reader/reader-conflict-dialog";

import type { DiagnosticReader } from "../../shared/diagnostic-report";
import { DiagnosticReportDialog, DiagnosticReportModal } from "../diagnostics/diagnostic-report-dialog";

type ReaderPanel = "layers";

import { freshModuleUrl } from "../reader/rejected-import";
import { useEditingTool } from "../reader/use-editing-tool";
import { useFingerWriting } from "../reader/use-finger-writing";
import { useToolStyle } from "../reader/use-tool-style";

const loadAssistant = import.meta.env.VITE_SCORE_ASSISTANT === "1" ? () => import("../reader/score-assistant") : null;
// Only use the new URL on the next press. Vite handles stylesheet failures separately.
let assistantRetryUrl: string | undefined;
const ReaderEditingControls = lazy(() =>
  import("../reader/reader-editing-controls").then((module) => ({
    default: module.ReaderEditingControls,
  })),
);

// The middle singer from the app mark, simplified for the reader's 44px button.
function AssistantIcon() {
  return (
    <svg aria-hidden="true" width="28" height="28" viewBox="0 0 28 28" fill="none"
      stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 4.5Q14 1.5 16.5 1.5M11 4.4C6 7 7.4 14 11 15Q8 15.5 7 18M16.6 4.2C22 6 21 13.5 17 15Q20 15.5 21 18" />
      <path d="M10.5 9q1 1.4 2 0m3 0q1 1.4 2 0" />
      <ellipse cx="14" cy="12.8" rx="1" ry="1.4" strokeWidth="1.3" />
      <path d="M14 20Q9 17.5 2 18L3.5 25Q9 24.2 14 26.5Q19 24.2 24.5 25L26 18Q19 17.5 14 20V24" />
    </svg>
  );
}

export default function ReaderPage() {
  const { choirId, scoreId } = useParams();
  const location = useLocation();
  const identity = useApplicationIdentity();
  return <ReaderPageContent key={`${identity.localUserId ?? "guest"}:${choirId}:${scoreId}:${location.search}`} />;
}

function ReaderPageContent() {
  const t = useMessages("reader");
  const { locale } = useAppLocale();
  const fullscreen = useReaderFullscreen();
  const compact = useCompactLayout();
  const location = useLocation();
  const navigate = useNavigate();
  const experience = new URLSearchParams(location.search).get("experience") === "1";
  const navigationType = useNavigationType();
  const readerReturn = navigationType !== "POP" ? location.state?.readerReturn : undefined;
  const returnedPanel = readerReturn?.panel === "layers";
  const { choirId = "", scoreId = "" } = useParams();
  const scorePath = `/choirs/${choirId}/scores/${scoreId}`;
  const identity = useApplicationIdentity();
  const opening = useReaderWorkspace({ choirId, scoreId, experience, identity });
  const playback = useSyncExternalStore(playbackStore.subscribe, playbackStore.getSnapshot);
  const playbackView = useSyncExternalStore(playbackViewStore.subscribe, playbackViewStore.getReaderSnapshot);
  const practicing = playback?.choirId === choirId && playback.score.id === scoreId;
  const xmlPracticing = practicing && playback.attachment.kind === 'musicxml';
  const comparing = practicing && playbackView === 'compare';
  const showingPlayback = practicing && (playbackView === 'xml' || playbackView === 'pdf-scrub');
  const workspace = opening.state.status === "ready" ? opening.state.workspace : null;
  const navigation = useAppNavigation();
  const [fitRequest, setFitRequest] = useState(0);
  const [navigationRequest, setNavigationRequest] = useState(0);
  const [zoom, setZoom] = useReturnState("zoom", 1);
  const [editingEditor, setEditingEditor] = useState<AnnotationEditor | null>(null);
  const [annotationInteraction, setAnnotationInteraction] =
    useState<AnnotationOverlayInteraction>("idle");
  const preferenceOwner = workspace?.ownerKey ?? `user:${identity.localUserId ?? "guest"}`;
  const annotationDock = useAnnotationDock(preferenceOwner);
  // Direct pen entry starts a stroke on the reading viewport. Don't refit the
  // paper between the first contact and the last sample of that stroke.
  const [enteringWithPen, setEnteringWithPen] = useState(false);
  const releasePen = (event: React.PointerEvent) => {
    if (event.pointerType === "pen") setEnteringWithPen(false);
  };
  const dockEdge = enteringWithPen ? undefined : annotationDock.edge;
  const { tool, entryToolMode, setEntryToolMode, startTool, selectTool } = useEditingTool(preferenceOwner);
  const { style: toolStyle, setStyle: setToolStyle } = useToolStyle(preferenceOwner, tool);
  const { color: toolColor, setColor: setToolColor } = useToolColor(preferenceOwner, tool);
  const { allowed: allowFingerWriting, setAllowed: setAllowFingerWriting } = useFingerWriting(preferenceOwner);
  const [activeLayerId, setActiveLayerId] = useState<string | null>(null);
  const [previousSession, setPreviousSession] = useState<string | null>(null);
  const sessionData = identity.session.data;
  const preview = sessionData && "assistantPreview" in sessionData && sessionData.assistantPreview === true;
  // A failed refresh can preserve an already authorized panel, never grant a new one.
  const panelSession = presentationSessionId(identity, previousSession);
  const assistantSession = identity.authenticatedSessionId
    ? (preview ? identity.authenticatedSessionId : null)
    : (panelSession === previousSession ? previousSession : null);
  if (previousSession !== assistantSession) setPreviousSession(assistantSession);
  const assistantScope = JSON.stringify([preferenceOwner, assistantSession, workspace?.scopeKey, workspace?.sessionEpoch, scorePath]);
  // undefined until first opened. Closing the panel keeps this score's session alive.
  const [assistant, setAssistant] = useState<boolean>();
  const [ScoreAssistant, setScoreAssistant] = useState<typeof import("../reader/score-assistant").default>();
  const [assistantLoadFailed, setAssistantLoadFailed] = useState(false);
  // The online-only panel is not in the offline shell. A failed download
  // must leave the score usable and allow a fresh attempt without a reload.
  async function toggleAssistant() {
    if (ScoreAssistant || assistant) return setAssistant(!assistant);
    if (!loadAssistant) return;
    setAssistantLoadFailed(false);
    setAssistant(true);
    try {
      const module: Awaited<ReturnType<typeof loadAssistant>> = assistantRetryUrl
        ? await import(/* @vite-ignore */ assistantRetryUrl)
        : await loadAssistant();
      setScoreAssistant(() => module.default);
    } catch (error) {
      if (error instanceof TypeError) assistantRetryUrl = freshModuleUrl(/^score-assistant-[\w-]+\.js$/);
      setAssistant(false);
      setAssistantLoadFailed(true);
    }
  }
  const [chromeVisible, setChromeVisible] = useReturnState("chrome", returnedPanel || readerReturn?.action === "annotate");
  const [readerPanel, setReaderPanel] = useReturnState<ReaderPanel | null>("panel", returnedPanel ? "layers" : null);
  const [layerPanelTab, setLayerPanelTab] = useState<"shared" | "personal">("shared");
  const [playbackEntryOpen, setPlaybackEntryOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [dismissedUploadNotice, setDismissedUploadNotice] = useState<string | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [guestNoteOpen, setGuestNoteOpen] = useState(false);
  const guestReadOnly = workspace?.ownerKey.startsWith("guest:") === true;
  const readerBackTrigger = useRef<HTMLButtonElement>(null);
  const focusRevealedTools = useRef(false);
  useEffect(() => {
    if (chromeVisible && focusRevealedTools.current) {
      focusRevealedTools.current = false;
      readerBackTrigger.current?.focus();
    }
  }, [chromeVisible]);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const [propertySlot, setPropertySlot] = useState<HTMLDivElement | null>(null);
  const [settingsSlot, setSettingsSlot] = useState<HTMLDivElement | null>(null);
  const layersTrigger = useRef<HTMLButtonElement>(null);
  const previousPanel = useRef(readerPanel);
  useEffect(() => {
    const closedLayers = previousPanel.current === "layers" && readerPanel === null;
    previousPanel.current = readerPanel;
    if (!closedLayers) return;
    const frame = requestAnimationFrame(() => layersTrigger.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [readerPanel]);
  useEffect(() => {
    ensureLoadingJourney("open-score", "direct");
  }, []);
  const { editor, persistence } = useAnnotationEditor(workspace);
  const editing = editor !== null && editor === editingEditor;
  const [exportOpen, setExportOpen] = useState(false);
  const [pausedReview, setPausedReview] = useState<string | null>(null);
  const [deferredNotes, setDeferredNotes] = useState<string | null>(null);
  const [conflictOpen, setConflictOpen] = useState(false);
  const conflictTrigger = useRef<HTMLButtonElement>(null);
  const previousConflictOpen = useRef(false);
  useEffect(() => {
    const closed = previousConflictOpen.current && !conflictOpen;
    previousConflictOpen.current = conflictOpen;
    if (!closed) return;
    const frame = requestAnimationFrame(() => conflictTrigger.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [conflictOpen]);
  const reader = useReaderSession(workspace, identity.authenticatedUserId, identity.authenticatedSessionId);
  useEffect(() => {
    if (!reader.snapshot.experienceRequired || experience) return;
    void navigation.afterEditing(() => {
      void navigate(readerHref({ choirId, scoreId, experience: true }, location.search), { replace: true, state: location.state });
    });
  }, [reader.snapshot.experienceRequired, experience, navigation, navigate, choirId, scoreId, location.search, location.state]);
  useEffect(() => {
    if (reader.snapshot.status !== "ready") return;
    let frame: number | undefined;
    const resume = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (window.document.hidden) return;
      const started = performance.now();
      frame = requestAnimationFrame(() => recordAction("reader-resume-frame", started));
    };
    window.document.addEventListener("visibilitychange", resume);
    return () => {
      window.document.removeEventListener("visibilitychange", resume);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [reader.snapshot.status]);

  const { score: latest, displayedOfflineScore, displayedSnapshot, document, offline: loadedOffline, cloudState, downloading, downloadMessage, preparation } = reader.snapshot;
  const score = displayedOfflineScore && displayedOfflineScore.currentVersion.id !== latest?.currentVersion.id ? displayedOfflineScore : latest;
  const documentScopeKey = document ? workspace?.scopeKey ?? null : null;
  const [inspectionAttempt, setInspectionAttempt] = useState(0);
  const offlineStatus = useOfflineScore(workspace, inspectionAttempt);
  const offline = offlineStatus?.scopeKey === workspace?.scopeKey ? offlineStatus?.record ?? null : loadedOffline;
  const downloadOffline = reader.download;
  useEffect(() => {
    if (document && workspace && documentScopeKey === workspace.scopeKey) {
      recordScoreOpened(driveCacheOwnerKey(workspace.ownerKey.startsWith("user:") ? workspace.ownerKey.slice(5) : null, choirId), choirId, scoreId);
    }
  }, [document, documentScopeKey, workspace, choirId, scoreId, identity.authenticatedUserId]);
  const sync = useReaderSync(workspace, {
    authenticatedUserId: identity.authenticatedUserId,
    sessionId: identity.authenticatedSessionId,
    trashed: cloudState === "trashed",
    confirmIdentity: identity.session.refetch,
  });
  const { annotationState: activeAnnotations, online, localOnly: guestExperience,
    status: syncStatus, syncing, reportOutcome,
    retry: manualSync, refreshConflicts, resolveConflict, lastCheckedAt } = sync;
  const savedChanged = !!displayedOfflineScore && !!offline && offline.versionId !== displayedOfflineScore.currentVersion.id;
  const readingOlder = !!displayedOfflineScore && (score !== latest || savedChanged || (!!displayedSnapshot && activeAnnotations?.supersededCopy === displayedSnapshot.key));
  const updated = savedChanged && offline.versionId === latest?.currentVersion.id && activeAnnotations?.supersededCopy !== offline.key;
  const versionMessage = readingOlder ? t(updated ? "reopenUpdatedScore" : "readingSavedVersion") : null;
  const versionFeedback = useFeedbackMessage();
  const { setMessage: showVersion } = versionFeedback;
  useEffect(() => {
    showVersion(document ? versionMessage : null, { duration: 5000 });
  }, [document, versionMessage, showVersion]);
  const layers = useReadingPreferenceProjection(workspace, [...activeAnnotations?.layers ?? []])
    .map(layer => layer.id === GUEST_NOTE_LAYER_ID ? { ...layer, name: t("previewNotes") } : layer).sort(compareLayers);
  // Only the saved objects belong to this copy. Live layers still govern visibility and revocation.
  const annotations = readingOlder ? displayedSnapshot?.annotationSnapshot.annotations ?? [] : activeAnnotations?.annotations ?? [];
  useLayoutEffect(() => {
    editor?.setReadOnlyLayers(readingOlder ? "all" : layers.filter(layer => !layer.canEdit).map(layer => layer.id));
  }, [editor, layers, readingOlder]);
  const pausedKey = syncStatus.kind === "paused" && workspace
    ? JSON.stringify([workspace.scopeKey, workspace.sessionEpoch, sync.paused.map(note => [note.id, note.updatedAt])])
    : null;
  const reviewingPaused = pausedKey !== null && pausedKey === pausedReview;
  const reviewPaused = () => { setMoreOpen(false); setPausedReview(pausedKey); };
  const deferPaused = () => { setPausedReview(null); setDeferredNotes(pausedKey); };
  const uploadNoticeKey = syncStatus.dismissible && workspace
    ? JSON.stringify([workspace.scopeKey, workspace.sessionEpoch, annotations.filter(note => note.state === "sync-error")
      .map(note => [note.id, note.syncErrorCode]).sort()])
    : null;
  const pendingCount = activeAnnotations?.pendingCount ?? 0;
  const conflicts = readingOlder ? [] : activeAnnotations?.conflicts ?? [];
  const editAvailability = readingOlder ? "read-only" : reader.snapshot.capability === "ready" && !activeAnnotations?.layersReady
    ? "preparing" : reader.snapshot.capability;
  const { layout, currentPage, setLayout, setCurrentPage } =
    useReaderPreferences({
      pageCount: document?.numPages,
      initialPage: readerReturn?.page,
      identity: identity.localUserId ?? "guest",
      choirId,
      scoreId,
    });
  const { message: toolMessage, setMessage: showToolHint } = useFeedbackMessage();
  const fingerHintShown = useRef(false);
  const handlePageZoom = useCallback((next: number) => {
    if (next !== zoom && toolMessage) showToolHint(null);
    setZoom(next);
  }, [zoom, toolMessage, showToolHint, setZoom]);
  const { message: historyMessage, setMessage: showHistory } = useFeedbackMessage();
  useEffect(() => editor?.subscribeHistory((action, page) => {
    showHistory(page === currentPage ? null : t(action === "undo" ? "undoneOnPage" : "redoneOnPage", { page }), { duration: 2500 });
  }), [editor, currentPage, showHistory, t]);
  const signInToAnnotate = loginHref(scorePath, { page: currentPage, action: "annotate" });
  const presentation = useReaderPresentation(reader.presentation, document, currentPage, editing);
  const follow = usePdfFollow(xmlPracticing && !editing && (playbackView === 'pdf' || playbackView === 'pdf-scrub') &&
    playback.score.currentVersion.id === score?.currentVersion.id && playback.score.currentVersion.sha256 === score.currentVersion.sha256
    ? playback : null, document, zoom <= 1 + FIT_ZOOM_TOLERANCE);
  const pager = usePagedReader({
    currentPage,
    pageCount: document?.numPages ?? 1,
    documentKey: `${documentScopeKey ?? "none"}:${score?.currentVersion.id ?? "none"}`,
    enabled: document !== null && layout === "page",
    beforePageChange: editing ? () => editor.prepareNavigation() : undefined,
    canCompletePage: editing ? editor.canNavigate : undefined,
    onPageChange: page => {
      follow.pause();
      setZoom(1);
      setCurrentPage(page);
    },
  });
  const requestPage = pager.request;
  const playingPage = follow.box?.page;
  useEffect(() => {
    if (!playingPage || pager.phase !== "idle" || playingPage === currentPage) return;
    // Commit directly like an external reading position. A swipe animation
    // would delay the downbeat and queue stale turns during fast seeks.
    const frame = requestAnimationFrame(() => {
      setCurrentPage(playingPage);
      if (layout === "continuous") setNavigationRequest(value => value + 1);
    });
    return () => cancelAnimationFrame(frame);
  }, [playingPage, pager.phase, currentPage, layout, setCurrentPage]);

  const guide = useReaderHint("reader-gesture-hint-seen", presentation.status === "visible" && !practicing && !editing && !moreOpen && !playbackEntryOpen && readerPanel === null && !exportOpen && !conflictOpen && !reviewingPaused, null);
  const closeScore = useCallback(() => {
    startLoadingJourney("exit-score", "warm");
    navigation.back(`/choirs/${choirId}`);
  }, [navigation, choirId]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        showingPlayback || comparing ||
        (event.target instanceof Element && Boolean(event.target.closest('.practice-dock'))) ||
        (event.target instanceof Element && Boolean(event.target.closest('dialog, [role="dialog"]'))) ||
        layout !== "page" ||
        readerPanel !== null || moreOpen || playbackEntryOpen || guide.visible ||
        editing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isEditableTarget(event.target)
      ) {
        return;
      }
      if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        requestPage("previous");
      }
      if (event.key === "ArrowRight" || event.key === "PageDown") {
        event.preventDefault();
        requestPage("next");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [editing, layout, moreOpen, playbackEntryOpen, guide.visible, readerPanel, requestPage, setZoom, showingPlayback, comparing]);

  const beginEditing = (pencil = false) => {
    if (readingOlder) return;
    if (cloudState === "trashed") {
      reportOutcome("trash-preserved");
      return;
    }
    if (!workspace) return;
    const preferenceKey = `reader-edit-layer:${workspace.scopeKey}`;
    const rememberedLayerId = readStringPreference(preferenceKey);
    const editableLayer =
      layers.find((layer) => layer.id === rememberedLayerId && layer.canEdit && (!pencil || layer.kind === "personal")) ??
      layers.find((layer) => layer.kind === "personal" && layer.canEdit) ??
      (pencil ? undefined : layers.find((layer) => layer.canEdit));
    if (!editableLayer || !editor?.begin()) return;
    showHistory(null);
    startTool(pencil);
    fingerHintShown.current = false;
    showToolHint(null);
    const hintKey = `reader-tool-style-hint:${preferenceOwner}`;
    if (!pencil && !readStringPreference(hintKey)) {
      showToolHint(t("toolStyleHint"), { duration: 4000 });
      writeStringPreference(hintKey, "seen");
    }
    setChromeVisible(true);
    setMoreOpen(false);
    setReaderPanel(null);
    setActiveLayerId(editableLayer.id);
    writeStringPreference(preferenceKey, editableLayer.id);
    setEnteringWithPen(pencil && !!annotationDock.edge);
    setEditingEditor(editor);
  };

  const requestEditing = () => {
    if (guestReadOnly) { setGuestNoteOpen(true); return; }
    if (layers.some((layer) => layer.canEdit)) {
      beginEditing();
      return;
    }
    if (editAvailability === "failed") {
      void reader.retryLayers();
      return;
    }
    if (editAvailability === "ready") beginEditing();
  };

  const finishEditing = async () => {
    if (!editor) return false;
    const result = await editor.finish();
    if (result !== "local-saved") { if (result) reportOutcome(result); return false; }
    setEditingEditor(null);
    reportOutcome(result);
    return true;
  };
  useExitLayer(editing, "editing", finishEditing);

  const diagnosticReader: DiagnosticReader = {
    ...(reader.snapshot.opening ? { opening: readerOpeningFacts(reader.snapshot.opening) } : {}),
    interactionMode: editing ? "editing" : "reading",
    pendingCount: activeAnnotations ? Math.min(9999, pendingCount) : null,
    conflictCount: activeAnnotations ? Math.min(9999, conflicts.length) : null,
  };
  const diagnosticDialog = <DiagnosticReportDialog reader={diagnosticReader} />;

  const presentationValue = { ...presentation.context, retryDocument: () => navigation.afterEditing(reader.retry) };
  const pending = { opening: reader.snapshot.opening, choirId, fileName: score?.fileName };
  // Keep the shell, back button and progress in place through first paint.
  const loadingScreen = <ReaderPresentationContext.Provider value={presentationValue}>
    <ReaderShell pending={pending} />
  </ReaderPresentationContext.Provider>;

  if (!workspace) {
    if (opening.state.status !== "failed") return loadingScreen;
    return <OrdinaryPage><main className="page-shell compact-page">
      <h1>{t("cannotOpen")}</h1>
      <p role="alert">{opening.state.message}</p>
      <BackButton className="primary-link" to={`/choirs/${choirId}`}>{t("backToDrive")}</BackButton>
      <Button className="secondary-button" onPress={opening.retry}>{t("retryWorkspace")}</Button>
      <details><summary>{t("moreHelp")}</summary>{diagnosticDialog}</details>
    </main></OrdinaryPage>;
  }

  const displayChoices = <Button className="secondary-button" onPress={() => navigation.afterEditing(reader.retry)}>{t("retryPdfReader")}</Button>;
  const loadError = reader.snapshot.error;
  if (loadError) {
    if (reader.snapshot.accessDenied && identity.onlineState === "signed-out") {
      return <SignedOutScore choirId={choirId} scorePath={scorePath} pending={loadingScreen} />;
    }
    return (
      <OrdinaryPage><main className="page-shell compact-page">
        <p className="eyebrow">{t("scoreReader")}</p>
        <h1>{t("cannotOpen")}</h1>
        <p className="hero__copy" role="alert">{loadError}</p>
        {reader.snapshot.opening && <p>{t("loadingStoppedAt", { phase: readerOpeningLabel(reader.snapshot.opening.phase, reader.snapshot.opening.source, locale).replace(/…$/, "") })}</p>}
        <BackButton className="primary-link" to={`/choirs/${choirId}`}>{t("backToDrive")}</BackButton>
        <Button className="secondary-button" onPress={() => navigation.afterEditing(reader.retry)}>{t("retryLoading")}</Button>
        <details><summary>{t("moreHelp")}</summary>{diagnosticDialog}</details>
      </main></OrdinaryPage>
    );
  }

  if (
    reader.snapshot.status !== "ready" ||
    !latest || !score ||
    !document ||
    documentScopeKey !== workspace.scopeKey
  ) {
    return loadingScreen;
  }

  const hasNewOfflineVersion =
    offline && offline.versionId !== latest.currentVersion.id;
  const goToPage = (page: number) => {
    follow.pause();
    const target = clamp(page, 1, document.numPages);
    if (layout === "page") requestPage(target);
    else {
      setCurrentPage(target);
      setNavigationRequest(value => value + 1);
    }
  };
  const selectLayout = (value: ReaderLayout) => {
    setZoom(1);
    setLayout(value);
    setMoreOpen(false);
  };
  const toggleChrome = () => {
    if (xmlPracticing) return;
    setPlaybackEntryOpen(false);
    setMoreOpen(false);
    setChromeVisible((visible) => !visible);
  };
  const openReaderPanel = (panel: ReaderPanel) => {
    setMoreOpen(false);
    setLayerPanelTab("shared");
    setReaderPanel(panel);
  };
  const selectEditingLayer = (layerId: string) => {
    if (!workspace) return;
    setActiveLayerId(layerId);
    writeStringPreference(`reader-edit-layer:${workspace.scopeKey}`, layerId);
  };
  const canEnterWithPencil = !readingOlder && !editing && layout === "page" && !guestReadOnly && !practicing &&
    !moreOpen && !playbackEntryOpen && !readerPanel && !exportOpen && !conflictOpen && !reviewingPaused && !guide.visible &&
    cloudState !== "trashed" && persistence !== "finishing" && layers.some(layer => layer.kind === "personal" && layer.canEdit);
  const annotationPageProps: AnnotationPageProps = {
    propertySlot,
    playingBox: follow.box,
    seekPdf: follow.seek,
    layers: readingOlder && editing ? layers.map(layer => ({ ...layer, canEdit: false })) : layers,
    annotations,
    editing,
    tool,
    allowFingerWriting,
    onFingerWritingBlocked: () => {
      if (fingerHintShown.current) return;
      fingerHintShown.current = true;
      showToolHint(t("fingerWritingDisabled"), { duration: 4000 });
    },
    toolColor,
    toolStyle,
    onPencilStart: canEnterWithPencil ? () => beginEditing(true) : undefined,
    onTextStyleChange: value => setToolStyle({ ...toolStyle, ...value }),
    activeLayerId,
    onInteractionChange: setAnnotationInteraction,
    editor,
  };

  const assistantVisible = chromeVisible && !editing && !practicing && !readerPanel && !moreOpen &&
    !playbackEntryOpen && !exportOpen && !guide.visible && !comparing && !conflictOpen && !reviewingPaused;
  const assistantOnline = online && !!identity.authenticatedUserId && cloudState === "active";
  return (
    <ReaderPresentationContext.Provider value={presentationValue}>
    <ReaderShell data-dock={editing ? dockEdge : undefined}
      onPointerUpCapture={enteringWithPen ? releasePen : undefined}
      onPointerCancelCapture={enteringWithPen ? releasePen : undefined}
      onLostPointerCapture={enteringWithPen ? releasePen : undefined}
      pending={presentation.status === "pending" ? pending : undefined} data-practicing={xmlPracticing || undefined} data-playback-view={showingPlayback || comparing ? 'xml' : undefined} aria-hidden={showingPlayback || comparing || undefined} inert={showingPlayback || comparing} data-chrome-visible={(chromeVisible && annotationInteraction !== "composing-text") || undefined}>
      <h1 className="visually-hidden">{scoreDisplayName(score.fileName)}</h1>
      {!xmlPracticing && !editing && !chromeVisible && !guide.visible && <Button
        className="reader-reveal-tools visually-hidden"
        onPress={() => { focusRevealedTools.current = true; toggleChrome(); }}
      >{t("showReaderTools")}</Button>}
      {editing && annotationInteraction !== "composing-text" && persistence === "failed" && <aside className="reader-alert" role="alert">{t("localSaveFailed")}</aside>}
      {cloudState === "trashed" ? (
        <aside className="reader-alert reader-alert--trash" role="alert">
          {t("trashedOfflineCopyRetained")}
        </aside>
      ) : null}
      {presentation.status === "failed" ? <div className="reader-display-recovery" role="alert">
        <span>{t("pageFailedDraftRetained")}</span>{displayChoices}{diagnosticDialog}
      </div> : null}
      {reader.snapshot.displayMessage && <ReaderDisplayNotice key={reader.snapshot.displayMessage} message={reader.snapshot.displayMessage} onDismiss={reader.dismissDisplayMessage} />}
      {guestNoteOpen && <GuestNoteDialog signInHref={signInToAnnotate} onClose={() => setGuestNoteOpen(false)} />}
      {!xmlPracticing && chromeVisible && !guide.visible ? (
      <header className="reader-chrome" data-no-native-selection data-editing={editing || undefined} aria-label={t("readerControls")} style={annotationInteraction === "composing-text" ? { display: "none" } : undefined}>
          {editing && annotationInteraction !== "composing-text" && <p className="reader-edit-gesture-hint">
            <span role="status">{historyMessage ?? toolMessage}</span>
            {!historyMessage && !toolMessage && <><strong>{t("editing")}</strong><span className="reader-edit-gesture-hint__detail">
              <span aria-hidden="true">·</span>{layout !== "page" ? t("twoFingerScroll") : zoom > 1 + FIT_ZOOM_TOLERANCE ? t("twoFingerPan") : t("twoFingerPageSwipe")}
            </span></>}
          </p>}
          {!editing && <div className="reader-chrome__leading">
            <ReaderToolButton ref={readerBackTrigger} aria-label={t("backToDrive")} className="reader-chrome__back reader-icon-button" onPress={closeScore}>
              <ArrowLeft aria-hidden="true" size={21} />
            </ReaderToolButton>
            {!compact && <ReaderToolButton aria-label={t("sharePdf")} className="reader-icon-button" onPress={() => setExportOpen(true)}>
              <Share aria-hidden="true" size={21} />
            </ReaderToolButton>}
          </div>}
          <div className="reader-chrome__actions-stack">
            <div className="reader-chrome__actions">
              {editing && <div className="reader-settings-slot" ref={setSettingsSlot} />}
              <ReaderToolButton
                aria-describedby={editAvailability === "ready" ? undefined : "reader-edit-status"}
                aria-label={editing ? t("finishEditing") : t("edit")}
                aria-description={editing ? t("resumeReadingHint") : t("startEditingHint")}
                className={editing ? "reader-icon-button reader-done-button" : "reader-icon-button"}
                data-state={editAvailability}
                isDisabled={!editing && (
                  readingOlder || editAvailability === "preparing" ||
                  (editAvailability === "read-only" && !guestReadOnly) ||
                  editAvailability === "trashed"
                )}
                onPress={() => editing ? navigation.afterEditing(() => { /* Completion is performed by the editing exit layer. */ }) : requestEditing()}
              >
                {editing ? <Check aria-hidden="true" size={24} strokeWidth={2.4} /> : <Pencil aria-hidden="true" size={21} />}
              </ReaderToolButton>
              {!editing && <ReaderToolButton
                ref={layersTrigger}
                aria-label={t("noteLayers")}
                aria-expanded={readerPanel === "layers"}
                className="reader-icon-button"
                onPress={() => { if (editing) navigation.afterEditing(() => openReaderPanel("layers")); else openReaderPanel("layers"); }}
              >
                <Layers aria-hidden="true" size={21} />
              </ReaderToolButton>}
              {!editing && <ReaderToolButton
                ref={moreTrigger}
                aria-label={t("more")}
                aria-expanded={moreOpen}
                className="reader-icon-button"
                onPress={() => setMoreOpen((open) => !open)}
              >
                <Ellipsis aria-hidden="true" size={21} />
              </ReaderToolButton>}
            </div>
            {editAvailability !== "ready" && !(editAvailability === "preparing" && readerPanel !== null) ? (
              <p
                className="reader-edit-status"
                data-state={editAvailability}
                id="reader-edit-status"
                role="status"
              >
                {editAvailability === "preparing"
                  ? t("preparingToEdit")
                  : readingOlder ? t("scoreReadOnly")
                  : editAvailability === "failed"
                    ? t("retryEditPreparation")
                    : editAvailability === "read-only"
                      ? <>{t("scoreReadOnly")}{!identity.localUserId && <Link to={signInToAnnotate}>{t("signInToAnnotate")}</Link>}</>
                      : t("restoreToEdit")}
              </p>
            ) : null}
          </div>
          {!editing && moreOpen ? (
            <Popover triggerRef={moreTrigger} isOpen={moreOpen} onOpenChange={setMoreOpen} isNonModal placement="bottom end" className="reader-more-popover"
              shouldCloseOnInteractOutside={element => !moreTrigger.current?.contains(element)}>
            <Dialog className="reader-more-menu" aria-label={t("moreReaderOptions")} data-no-native-selection>
              <header className="reader-menu-heading"><strong>{t("readerOptions")}</strong><Button className="icon-button" aria-label={t("closeReaderOptions")} onPress={() => setMoreOpen(false)}><X size={20} aria-hidden="true" /></Button></header>
              <IdentityNotice identity={identity} />
              {compact && <Button onPress={() => { setMoreOpen(false); setExportOpen(true); }}>
                <Share aria-hidden="true" size={18} />{t("sharePdf")}
              </Button>}
              {guestExperience && <section aria-label={t("previewNotes")}><h2>{t("previewNotes")}</h2><p>{t("previewNotesRetention")}</p>
                <Button onPress={() => { if (workspace) void clearGuestNotes(workspace).then(() => reportOutcome("local-saved")).catch(() => reportOutcome("failed")); }}>{t("clearPreviewNotes")}</Button>
              </section>}
              {!editing && <>
              <section aria-label={t("layoutAndZoom")} className="reader-options-display"><div className="reader-option-heading"><h2>{t("readingMode")}</h2>
              {fullscreen.supported && <Button className="reader-option-action" onPress={() => void fullscreen.toggle()}><Maximize size={15} aria-hidden="true" />{fullscreen.active ? t("exitFullScreen") : t("readFullScreen")}</Button>}</div>
              <FeedbackMessage feedback={fullscreen.feedback} />
              <div className="segmented-control" aria-label={t("pageLayout")}>
                <Button
                  aria-pressed={layout === "page"}
                  onPress={() => selectLayout("page")}
                >
                  <BookOpen aria-hidden="true" size={18} />
                  <span>{t("pageLayoutMode")}</span>
                </Button>
                <Button
                  aria-pressed={layout === "continuous"}
                  onPress={() => selectLayout("continuous")}
                >
                  <Rows3 aria-hidden="true" size={18} />
                  <span>{t("continuousLayoutMode")}</span>
                </Button>
              </div>
              <div className="reader-more-menu__zoom" aria-label={t("zoomControls")}>
                <Button aria-label={t("fitToPage")} onPress={() => { setZoom(1); setFitRequest(value => value + 1); }}>
                  <Maximize2 aria-hidden="true" size={18} />
                  <span>{t("fitToPage")}</span>
                </Button>
                <Button
                  aria-label={t("zoomOut")}
                  onPress={() => setZoom((value) => Math.max(layout === "continuous" ? 0.1 : 1, value - 0.25))}
                >
                  <Minus aria-hidden="true" size={18} />
                </Button>
                <span aria-live="polite">{Math.round(zoom * 100)}%</span>
                <Button
                  aria-label={t("enlarge")}
                  onPress={() => setZoom((value) => Math.min(MAX_READER_ZOOM, value + 0.25))}
                >
                  <Plus aria-hidden="true" size={18} />
                </Button>
              </div>
              </section>
              <section aria-label={t("localOfflineCopy")}><div className="reader-option-heading reader-option-heading--status"><h2><HardDrive size={17} aria-hidden="true" />{t("offlineUse")}</h2>
              <p className="reader-more-menu__status" role="status">
                {offlinePreparationDescription(preparation, offlineStatus ? { record: offline, invalid: offlineStatus.invalid, readFailed: offlineStatus.readFailed } : null, latest.currentVersion.id, locale)}
              </p></div>
              {offlineStatus?.readFailed && <Button className="secondary-button" onPress={() => setInspectionAttempt(value => value + 1)}>{t("retryVerification")}</Button>}
              {versionMessage && <p>{versionMessage}</p>}
              {!offlineStatus?.readFailed && (!offlineStatus || !offline || offlineStatus.invalid || hasNewOfflineVersion || preparation.phase === "failed" || downloading) && (
              <Button
                isDisabled={(preparation.phase === "preparing" && preparation.intent === "explicit") || cloudState === "trashed"}
                onPress={() => void downloadOffline()}
              >
                <HardDrive aria-hidden="true" size={18} />
                {downloading ? preparation.phase === "preparing" && preparation.intent === "automatic" ? t("finishOfflineInBackground") : t("preparingOffline") : preparation.phase === "failed" ? t("retrySaveOffline") : hasNewOfflineVersion ? t("updateOfflineCopy") : t("saveForOffline")}
              </Button>
              )}
              {downloadMessage && preparation.phase === "idle" && <p className="reader-more-menu__status" role="status">{downloadMessage}</p>}
              </section>
              <section aria-label={t("noteSaveAndSync")}>
                <div className="reader-option-heading"><h2><RefreshCw size={17} aria-hidden="true" />{t("noteSync")}</h2>
                {!guestExperience && <Button
                  className="reader-option-action"
                  data-offline={!online || undefined}
                  aria-label={!online ? t("syncWhenOnline") : syncing ? t("syncingShort") : sync.retrySuggested ? t("retrySynchronization") : t("syncNow")}
                  aria-description={online ? t("syncNotesDescription") : undefined}
                  isDisabled={!sync.canRetry}
                  onPress={() => void manualSync()}
                >
                  {!online ? t("syncWhenOnline") : syncing ? t("syncingShort") : sync.retrySuggested ? t("retry") : t("sync")}
                </Button>}
                </div>
                {guestExperience ? <p className="reader-more-menu__status" role="status">{syncStatus.message}</p> : <>
                  <dl className="reader-sync-details">
                    <div><dt>{t("localChangesAndUpload")}</dt><dd data-kind={syncStatus.kind} role="status">{syncStatus.message}</dd></div>
                    <div><dt>{t("lastCloudNoteCheck")}</dt><dd>{lastCheckedAt !== null ? new Date(lastCheckedAt).toLocaleString(locale, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) : t("unconfirmed")}</dd></div>
                  </dl>
                  {pausedKey && <Button onPress={reviewPaused}>{t("handlePaused")}</Button>}
                  <p className="reader-sync-explanation">{t("syncStatusExplanation")}</p>
                </>}
              </section>
              </>}
              <Link to={experience ? "/appearance?experience=1" : "/appearance"}>{t("appearanceSettings")}</Link>
              <Button className="secondary-button" onPress={() => { setMoreOpen(false); setFeedbackOpen(true); }}>{t("problemFeedback")}</Button>
              <Button className="secondary-button" onPress={() => { setMoreOpen(false); setChromeVisible(false); guide.show(); }}>{t("viewReaderGuide")}</Button>
            </Dialog>
            </Popover>
          ) : null}
        </header>
      ) : null}

      {loadAssistant && assistantSession && !guestReadOnly && cloudState !== "trashed" && !reader.snapshot.accessDenied &&
        <>
        {assistantVisible && (assistantOnline || assistant !== undefined) &&
        <div className="reader-playback-entries reader-assistant-entry">
          {assistantLoadFailed && <span role="alert">{t("assistant.loadFailed")}</span>}
          <ReaderToolButton placement="left" className="reader-playback-entry" aria-busy={!!assistant && !ScoreAssistant} aria-label={t("assistant.title")} aria-expanded={!!assistant}
            onPress={() => void toggleAssistant()}>
            <AssistantIcon />
          </ReaderToolButton>
        </div>}
        {ScoreAssistant && assistant !== undefined && <ScoreAssistant fileName={score.fileName} user={identity.authenticatedUserId} key={JSON.stringify([assistantScope, score.currentVersion.id])}
          visible={assistant && assistantVisible} online={assistantOnline}
          pdf={document} page={currentPage} version={score.currentVersion.id} path={"/api" + scorePath}
          onClose={() => setAssistant(false)} />}
        </>}
      {!practicing && !editing && <ReaderTools key={workspace.scopeKey}
        compact={compact} chromeVisible={chromeVisible} obscured={guide.visible || playbackEntryOpen}
        onRead={() => setChromeVisible(false)} />}

      {!practicing && !editing && (chromeVisible || playbackEntryOpen) && !guide.visible && workspace && (
        <ReaderPracticeLauncher key={`${workspace.scopeKey}:${identity.authenticatedSessionId}`}
          source={{ score, choirId, ownerKey: workspace.ownerKey, sessionId: identity.authenticatedSessionId, experience: workspace.ownerKey.startsWith("experience:") }}
          availability={cloudState === "trashed" || reader.snapshot.accessDenied ? "unavailable" : !online ? "offline" : cloudState === "checking" ? "checking" :
            cloudState === "active" ? "online" : loadedOffline ? "offline" : "unavailable"}
          canUpload={reader.snapshot.canUploadAttachments === true && !guestExperience}
          open={playbackEntryOpen} onOpenChange={setPlaybackEntryOpen}
          onChanged={async update => {
            const refresh = syncReader(workspace, { push: false, fresh: true });
            // A confirmed upload can close the picker. Reader sync reports
            // failures and access changes through its existing subscription.
            if (update) void refresh.catch(() => undefined);
            else await refresh;
          }} />
      )}

      {!editing && (xmlPracticing || chromeVisible) && !guide.visible ? (
        <>
          {follow.control}
          <PageNavigatorPanel
            compact={xmlPracticing}
            key={score.currentVersion.id}
            document={document}
            currentPage={currentPage}
            onSelect={goToPage}
          />
        </>
      ) : null}

      {editing && editor && !enteringWithPen && annotationInteraction === "idle" ? (
        <AnnotationDock key={preferenceOwner} placement={annotationDock} propertiesRef={setPropertySlot}>
          <Suspense fallback={<p role="status">{t("preparingNoteTools")}</p>}>
            {/* Normal checkpoints and history are serialized by the editor;
                toggling disabled here makes the toolbar flash on every save. */}
            <ReaderEditingControls
              settingsSlot={settingsSlot}
              dockEdge={dockEdge}
              localOnly={guestExperience}
              isDisabled={readingOlder || persistence === "failed"}
              editor={editor}
              layers={layers}
              tool={tool}
              entryToolMode={entryToolMode}
              onEntryToolChange={setEntryToolMode}
              allowFingerWriting={allowFingerWriting}
              onFingerWritingChange={allowed => {
                setAllowFingerWriting(allowed);
                fingerHintShown.current = false;
                showToolHint(null);
              }}
              toolColor={toolColor}
              toolStyle={toolStyle}
              onStyleChange={setToolStyle}
              onColorChange={setToolColor}
              activeLayerId={activeLayerId}
              onOpenShapePicker={() => showToolHint(null)}
              onToolChange={next => {
                selectTool(next);
                showToolHint(null);
                if (next === "select") showToolHint(t("lassoHint"), { duration: 3500, once: "lasso" });
              }}
              onLayerChange={selectEditingLayer}
              onOpenLayers={tab => { setLayerPanelTab(tab); setReaderPanel("layers"); }}
            />
          </Suspense>
        </AnnotationDock>
      ) : null}

      {guide.visible && <ReaderGuide layout={layout} onDismiss={guide.dismiss} />}

      <FeedbackMessage feedback={versionFeedback} />
      {hasNewOfflineVersion && !readingOlder ? (
        <aside className="reader-alert" role="status">
          {t("newerOfflineVersionAvailable")}
        </aside>
      ) : null}
      {exportOpen && workspace && <ExportDialog originalOnly={readingOlder} layers={layers} workspace={workspace} source={document} score={score} authenticatedUserId={identity.authenticatedUserId} onClose={() => setExportOpen(false)} />}
      {readerPanel === "layers" ? (
        <ModalOverlay className="reader-panel-backdrop reader-layers-backdrop" isOpen isDismissable
          onOpenChange={(open) => { if (!open) setReaderPanel(null); }}>
          <Modal className="reader-panel reader-layers-dialog">
            <Dialog preserveOnNavigate aria-label={t("noteLayers")} className="reader-layers-content" data-no-native-selection>
              <header className="reader-panel__header">
                <strong>{t("noteLayers")}</strong>
                <Button autoFocus className="icon-button" aria-label={t("closeLayerDisplay")} onPress={() => setReaderPanel(null)}>
                  <X aria-hidden="true" size={21} />
                </Button>
              </header>
              <ReaderLayerPanel
                page={currentPage}
                initialTab={layerPanelTab}
                workspace={workspace}
                layers={activeAnnotations?.layers ?? []}
                signedIn={Boolean(identity.authenticatedUserId) && !guestExperience}
              />
            </Dialog>
          </Modal>
        </ModalOverlay>
      ) : null}

      {feedbackOpen && <DiagnosticReportModal reader={diagnosticReader} isOpen onOpenChange={setFeedbackOpen} />}
      {!editing && conflicts.length > 0 && !conflictOpen ? (
        <aside className="annotation-conflicts annotation-conflicts--compact" aria-label={t("localNoteConflicts")}>
          <span>{t("compareConflictCount", { count: conflicts.length })}</span>
          <Button ref={conflictTrigger} onPress={() => { setMoreOpen(false); setReaderPanel(null); setConflictOpen(true); }}>{t("view")}</Button>
        </aside>
      ) : null}
      {!readingOlder && !editing && conflictOpen && <ReaderConflictDialog key={`${workspace.scopeKey}:${workspace.sessionEpoch}:${score.currentVersion.id}`}
        conflicts={conflicts} document={document} layers={layers} annotations={annotations} online={online}
        onRefresh={refreshConflicts} onResolve={resolveConflict} syncStatus={syncStatus} canRetry={sync.canRetry} onRetry={manualSync} onClose={() => setConflictOpen(false)} />}
      {!editing && pausedKey && pausedKey === pausedReview && <PausedNotesDialog
        workspace={workspace} notes={sync.paused} layers={layers} online={online}
        onClose={() => setPausedReview(null)} onLater={deferPaused}
        onManage={() => { setPausedReview(null); setLayerPanelTab("personal"); setReaderPanel("layers"); }} />}
      {!editing && pausedKey && pausedKey !== deferredNotes && pausedKey !== pausedReview &&
        <aside className="annotation-conflicts" data-kind="paused" aria-label={t("noteSync")}>
          {syncStatus.summary}
          <div>
            <Button onPress={reviewPaused}>{t("handlePaused")}</Button>
            <Button onPress={deferPaused}>{t("resolveLater")}</Button>
          </div>
        </aside>}
      {!editing && (syncStatus.kind === "failed" || syncStatus.kind === "risk") &&
        (uploadNoticeKey === null || uploadNoticeKey !== dismissedUploadNotice) ? (
        <aside className="annotation-conflicts" aria-label={t("noteSyncProblems")}>
          <strong>{syncStatus.message}</strong>
          <div>
            {!guestExperience && <Button isDisabled={!sync.canRetry} onPress={() => void manualSync()}>
              {online ? t("retrySynchronization") : t("syncWhenOnline")}
            </Button>}
            {uploadNoticeKey !== null && <Button aria-label={t("dismissSyncNotice")} onPress={() => setDismissedUploadNotice(uploadNoticeKey)}>{t("close")}</Button>}
          </div>
        </aside>
      ) : null}
      <div className="reader-stage">
        {layout === "page" ? (
          <PageLayout
            document={document}
            currentPage={currentPage}
            zoom={zoom}
            fitRequest={fitRequest}
            onZoomChange={handlePageZoom}
            onToggleChrome={toggleChrome}
            onDismiss={!xmlPracticing && !editing && !moreOpen && !playbackEntryOpen && !readerPanel && !exportOpen && !guide.visible ? closeScore : undefined}
            annotationProps={annotationPageProps}
            pager={pager}
          />
        ) : (
          <ContinuousLayout
            navigationRequest={navigationRequest}
            fitRequest={fitRequest}
            document={document}
            currentPage={currentPage}
            zoom={zoom}
            onZoomChange={setZoom}
            onPageChange={page => { if (page !== currentPage) follow.pause(); setCurrentPage(page); }}
            onToggleChrome={toggleChrome}
            annotationProps={annotationPageProps}

          />
        )}
      </div>
    </ReaderShell>
    {practicing && playback.attachment.kind === 'musicxml' && <ComparisonPdf
      key={`${playbackStore.getGeneration()}:${score.currentVersion.id}`}
      active={comparing} document={document} initialPage={currentPage} annotationProps={annotationPageProps}
    />}
    </ReaderPresentationContext.Provider>
  );
}

function readStringPreference(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStringPreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Editing remains available when persistent preferences are unavailable.
  }
}

function clamp(value: number, minimum: number, maximum: number) {
  if (!Number.isFinite(value)) return minimum;
  return Math.min(maximum, Math.max(minimum, value));
}

function compareLayers(left: AnnotationLayerSummary, right: AnnotationLayerSummary) {
  if (left.kind !== right.kind) return left.kind === "shared" ? -1 : 1;
  return left.sortOrder - right.sortOrder || left.name.localeCompare(right.name, "zh-CN");
}

function isEditableTarget(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
  );
}

function SignedOutScore({ choirId, scorePath, pending }: { choirId: string; scorePath: string; pending: React.ReactNode }) {
  const t = useMessages("reader");
  const tEntry = useMessages("entry");
  const [preview, setPreview] = useState<boolean>();
  useEffect(() => {
    // Only the public directory identifies the preview. Entering it writes a
    // shared guest cookie, so leave admission to the drive after a deliberate click.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    void loadPreviewChoir(controller.signal).then(choir => {
      clearTimeout(timer);
      setPreview(choir?.id === choirId);
    });
    return () => { clearTimeout(timer); controller.abort(); };
  }, [choirId]);

  if (preview === undefined) return pending;
  return <OrdinaryPage><div className="app-page auth-page">
    <AppHeader />
    <main className="auth-layout">
      <section className="auth-card" aria-labelledby="score-sign-in-title">
        <h1 id="score-sign-in-title">{preview ? t("previewScoreTitle") : t("signInToOpenScore")}</h1>
        <p className="auth-description">{preview ? t("previewScoreHint") : t("signInRequiredForScore")}</p>
        <div className="score-sign-in-actions">
          {preview ? <Link className="primary-link" to={`/choirs/${choirId}`}>{t("openPreviewDrive")}</Link> : <>
            <Link className="primary-link" to={loginHref(scorePath, { action: "open" })}>{tEntry("drive.login")}</Link>
            <BackButton className="text-button auth-read-only" to={`/choirs/${choirId}`}>{t("backToDrive")}</BackButton>
          </>}
        </div>
      </section>
    </main>
  </div></OrdinaryPage>;
}
