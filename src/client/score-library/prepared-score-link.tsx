import { useMessages } from "../../i18n";
import { FeedbackMessage } from "../components/feedback-message";
import { useFeedbackMessage } from "../components/use-feedback-message";
import { readerHref } from "../reader/reader-entry";
import { holdUpdate } from "../updates/update-safety";
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useNavigate } from "react-router-dom";
import type { ScoreSummary } from "../../shared/scores";
import { guestOwnerSystemKey, localDatabase } from "../platform/local-database";
import { captureOfflineFileFence } from "../offline/preparation-tasks";
import { authenticatedLocalOwnerKey, createLocalWorkspace, experienceOwnerKey, resolveLocalWorkspace, type LocalWorkspaceOwnerKey } from "../platform/local-workspace";
import { untilAborted } from "../platform/abortable";
import { findVerifiedOfflineScore } from "../offline/offline-score-verification";
import { useOfflineScore } from "../offline/use-offline-score";
import { acquireReaderDocument } from "../reader/reader-document-cache";
import { loadPdfDocument, type PdfDocumentSource, type PdfLoadProgress } from "../reader/pdf-document";
import { acquireScorePdf } from "../offline/score-pdf-download";
import { OfflinePreparation } from "../offline/offline-score";
import { pdfFailureCategory } from "../diagnostics/diagnostics";
import { ScoreLink } from "./score-link";
import { ScoreDownloadProgress } from "./score-download-progress";
import { openings, type OpenRequest } from "./score-openings";
import "./prepared-score-link.css";

// Leaving the list withdraws navigation, not the download. Only a fresh
// selection can send the user back to the reader.
let selection: { request: OpenRequest; navigate: () => void } | null = null;
const listeners = new Map<string, Set<() => void>>();
function notify(target: string) {
  listeners.get(target)?.forEach(listener => listener());
}

function useOpening(target: string) {
  const subscribe = useCallback((listener: () => void) => {
    const set = listeners.get(target) ?? new Set();
    listeners.set(target, set);
    set.add(listener);
    return () => {
      set.delete(listener);
      if (!set.size) listeners.delete(target);
    };
  }, [target]);
  return useSyncExternalStore(subscribe, () => openings.get(target)?.progress);
}

type Props = Omit<ComponentProps<typeof ScoreLink>, "onOpen" | "children"> & { children: ReactNode | ((opening: boolean, percent: number | null) => ReactNode); score: ScoreSummary; sessionId: string | null; onOpen: (scrollY?: number, local?: boolean) => void };
export function PreparedScoreLink({ score, sessionId, children, ...props }: Props) {
  const t = useMessages("library");
  const navigate = useNavigate();
  const guestOwner = useLiveQuery(async () => (await localDatabase.system.get(guestOwnerSystemKey(score.choirId)))?.value ?? null, [score.choirId]);
  const owner = props.userId ? authenticatedLocalOwnerKey(props.userId) : guestOwner as LocalWorkspaceOwnerKey | null;
  const workspace = owner ? createLocalWorkspace(props.experience ? experienceOwnerKey(owner) : owner, score.choirId, score.id) : null;
  const offline = useOfflineScore(workspace);
  // Resolving a first guest owner is not a new selection. User, session and
  // immutable target changes always withdraw the pending navigation.
  const target = JSON.stringify([props.userId, sessionId, score.choirId, score.id, score.currentVersion.id, props.experience]);
  const scoreKey = JSON.stringify([props.userId, score.choirId, score.id, props.experience]);
  const progress = useOpening(target);
  const opening = progress !== undefined;
  const percent = opening && progress?.phase === "file" && progress.totalBytes && progress.loadedBytes !== null
    ? Math.min(100, Math.floor(progress.loadedBytes / progress.totalBytes * 100)) : null;
  const container = useRef<HTMLDivElement>(null);
  const feedback = useFeedbackMessage();
  const { setMessage } = feedback;
  const [stateTarget, setStateTarget] = useState(target);
  if (stateTarget !== target) { setStateTarget(target); setMessage(null); }
  useLayoutEffect(() => {
    // Retire an older version or session even if it was downloading in the background.
    for (const [key, request] of openings) {
      if (key !== target && request.scoreKey === scoreKey) request.cancel();
    }
    return () => {
      const request = openings.get(target);
      if (request && selection?.request === request) selection = null;
    };
  }, [scoreKey, target]);
  const saved = offline?.scopeKey === workspace?.scopeKey && !offline?.invalid ? offline?.record : null;
  // A stale offline hint must not block uncached downloads. With an actual
  // verified copy, a disconnected list can still open the last saved version.
  const canOpenSaved = () => props.local || (!!saved && (!navigator.onLine || saved.versionId === score.currentVersion.id));
  const open = async () => {
    const scrollY = window.scrollY;
    const enterReader = () => {
      props.onOpen(scrollY);
      void navigate(readerHref({ choirId: score.choirId, scoreId: score.id, experience: props.experience === true }));
    };
    const pending = openings.get(target);
    if (pending) {
      selection = { request: pending, navigate: enterReader };
      return;
    }
    setMessage(null);
    let lease: ReturnType<typeof acquireReaderDocument> | null = null;
    let task: ReturnType<typeof loadPdfDocument> | null = null;
    let preparation: OfflinePreparation | null = null;
    const abort = new AbortController();
    let cancelled = false;
    const release = () => { lease?.release(); if (task) void task.destroy().catch(() => undefined); };
    const releaseUpdate = holdUpdate();
    const finish = () => {
      releaseUpdate();
      if (selection?.request === current) selection = null;
      if (openings.get(target) !== current) return;
      openings.delete(target);
      notify(target);
    };
    const current: OpenRequest = {
      progress: null, scoreKey, choirId: score.choirId,
      cancel: () => {
        if (cancelled) return;
        cancelled = true;
        abort.abort();
        release();
        finish();
      },
    };
    openings.set(target, current);
    notify(target);
    selection = { request: current, navigate: enterReader };
    try {
      // Resolve first-visit guest ownership for the same cache the reader uses.
      // Slow/unavailable local storage must not prevent loading an online PDF.
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(100)]);
      const targetWorkspace = workspace ?? await untilAborted(resolveLocalWorkspace({
        authenticatedUserId: null, experience: props.experience, choirId: score.choirId, scoreId: score.id, signal,
      }), signal).catch(() => null);
      if (cancelled) return;
      if (targetWorkspace && (!props.userId || sessionId)) {
        const fence = captureOfflineFileFence(targetWorkspace);
        preparation = new OfflinePreparation(targetWorkspace, score, props.userId ?? null, fence);
        void fence.catch(() => undefined);
      }
      let downloadedPdf: Uint8Array<ArrayBuffer> | undefined;
      const source: PdfDocumentSource = async (loadingSignal, report) => {
        const download = acquireScorePdf(targetWorkspace?.ownerKey ?? "online:guest", score, value => report({ phase: "file", ...value }), AbortSignal.any([abort.signal, loadingSignal]));
        try {
          // PDF.js may transfer its input buffer. Each decoder gets a copy;
          // the shared bytes remain intact for offline saving.
          const data = await download.promise;
          if (preparation) downloadedPdf = new Uint8Array(data);
          return data.slice(0);
        } finally { download.release(); }
      };
      const onProgress = (value: PdfLoadProgress) => {
        if (cancelled) return;
        current.progress = value;
        notify(target);
      };
      lease = targetWorkspace ? acquireReaderDocument({ ...targetWorkspace, source, sourceKind: "cloud", versionId: score.currentVersion.id, onProgress }) : null;
      task = lease ? null : loadPdfDocument(source, score.currentVersion.id, onProgress);
      const cloud = lease ? lease.promise : task!.promise.then(result => result.document);
      // A tap can beat the row's live query. Join its verification without
      // delaying a first download. Only the current version can win locally.
      const local = targetWorkspace && offline?.scopeKey !== targetWorkspace.scopeKey
        ? untilAborted(findVerifiedOfflineScore(targetWorkspace), AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]))
          .then(record => {
            if (record?.versionId !== score.currentVersion.id) throw new Error("offline_version_unavailable");
            return null;
          })
        : null;
      // Preserve the original download error when neither source is usable.
      const document = local ? await Promise.any([cloud, local]).catch(() => cloud) : await cloud;
      if (cancelled) return;
      if (!document) {
        abort.abort();
        if (selection?.request === current) selection.navigate();
        return;
      }
      // A successful library open owns verification through navigation, using
      // the complete download or the bytes of an already decoded document.
      const bytes = downloadedPdf;
      downloadedPdf = undefined;
      void preparation?.prepare("opened", async () => bytes ?? document.getData());
      if (selection?.request === current) selection.navigate();
    } catch (error) {
      if (!cancelled && selection?.request === current) setMessage(pdfFailureCategory(error) === "network"
        ? t("scoreOpenNetworkRetry") : t("scoreOpenRetry"), { duration: 8000 });
    } finally {
      preparation?.dispose();
      preparation = null;
      if (!cancelled) release();
      finish();
    }
  };
  return <div ref={container} className="prepared-score-open">
    <div className="prepared-score-target" aria-busy={opening || undefined}>
      <ScoreLink {...props} onClick={event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || canOpenSaved()) return;
        event.preventDefault();
        void open();
      }} onOpen={() => { selection = null; props.onOpen(undefined, props.local || saved?.versionId !== score.currentVersion.id); }}>{typeof children === "function" ? children(opening, percent) : children}</ScoreLink>
    </div>
    <span className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">{opening ? t("scoreOpeningNamed", { name: props.label }) : ""}</span>
    {percent !== null && <span className="prepared-score-progress"><ScoreDownloadProgress percent={percent} /></span>}
    {opening && <button type="button" className="prepared-score-cancel" aria-label={t("scoreCancelOpeningNamed", { name: props.label })} onClick={() => {
      openings.get(target)?.cancel(); container.current?.querySelector("a")?.focus();
    }}>{t("cancel")}</button>}
    <FeedbackMessage feedback={feedback} closeLabel={t("scoreCloseOpenFeedback")} />
  </div>;
}
