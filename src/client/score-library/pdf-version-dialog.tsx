import { useMessages } from "../../i18n";
import { holdUpdate } from "../updates/update-safety";
import { uploadPdf, UPLOAD_TIMEOUT_MS, type UploadProgress } from "./upload-transport";
import { UploadProgressView } from "./upload-progress-view";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { MAX_PDF_BYTES, scoreVersionHistorySchema, scoreVersionSummarySchema, type ScoreSummary, type ScoreVersionHistory } from "../../shared/scores";
import { PDF_UPLOAD_RECOVERY_MS } from "../../shared/pdf-uploads";
import { authClient } from "../auth/auth-client";
import { diagnosticFetch, parseDiagnosticResponse } from "../diagnostics/diagnostics";
import { LibraryTaskDialog } from "./library-task-dialog";
import { uploadMessage } from "./library-format";
import { PdfVersionPreview } from "./pdf-version-preview";
import { pdfUploadJournal, readPdfUpload, type PdfUploadRecord } from "./pdf-upload-recovery";

type Version = ScoreSummary["currentVersion"];
export function PdfVersionDialog({ choirId, score, writable = true, ownerUserId, onClose, onComplete }: {
  ownerUserId?: string; writable?: boolean; choirId: string; score: ScoreSummary;
  onClose(): void; onComplete(message: string): void | Promise<void>;
}) {
  const t = useMessages("library");
  const session = authClient.useSession();
  const [initialUser] = useState(ownerUserId ?? session.data?.user.id);
  const path = `/api/choirs/${choirId}/scores/${score.id}`;
  const uploadPath = `${path}/versions`;
  const journal = pdfUploadJournal(initialUser ?? "", uploadPath);
  const [openingUpload] = useState(() => journal.pending().at(-1));
  const recovery = useRef<PdfUploadRecord | undefined>(openingUpload);
  const recoveryController = useRef<AbortController | null>(null);
  const [history, setHistory] = useState<ScoreVersionHistory | null>(null);
  const [selected, setSelected] = useState<Version | null>(null);
  const [ready, setReady] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [keepGeneratedXml, setKeepGeneratedXml] = useState(true);
  const [choiceLocked, setChoiceLocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(() => openingUpload ? t("pdfUploadWaitingForResult") : null);
  const [transfer, setTransfer] = useState<{ name: string; progress?: UploadProgress } | null>(null);
  const uploading = transfer !== null;
  const [uncertain, setUncertain] = useState(!!openingUpload);
  const [needsFile, setNeedsFile] = useState(false);
  const [publishUncertain, setPublishUncertain] = useState(false);
  const publishController = useRef<AbortController | null>(null);
  const uploadController = useRef<AbortController | null>(null);
  const canWrite = writable && !session.isPending && !session.error && !!initialUser && initialUser === session.data?.user.id;
  const identityValid = useRef(false);
  useLayoutEffect(() => {
    identityValid.current = canWrite;
    if (!canWrite) recoveryController.current?.abort();
    if (!identityValid.current && uploadController.current) {
      uploadController.current.abort();
      uploadController.current = null;
      setBusy(false); setTransfer(null); setUncertain(true);
      setMessage(t("pdfUploadWaitingForResult"));
    }
    if (!identityValid.current && publishController.current) {
      publishController.current.abort(); publishController.current = null;
      setBusy(false); setPublishUncertain(true); setMessage(t("pdfUploadWaitingForResult"));
    }
  }, [initialUser, session.data?.user.id, session.isPending, canWrite, t]);
  useLayoutEffect(() => () => {
    uploadController.current?.abort();
    uploadController.current = null;
    publishController.current?.abort();
    publishController.current = null;
    recoveryController.current?.abort();
  }, [path]);
  useEffect(() => {
    if (!uploading) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploading]);
  const candidate = useRef<string | null>(null);
  const mounted = useRef(true);
  const reportLoadFailure = useEffectEvent(() => setMessage(t("pdfVersionPdf")));
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void diagnosticFetch(`${path}/versions`, { signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error("history_unavailable");
      const result = await parseDiagnosticResponse(response, scoreVersionHistorySchema);
      if (mounted.current) setHistory(result);
    }).catch(() => { if (mounted.current) reportLoadFailure(); });
    return () => {
      mounted.current = false;
      controller.abort();
      if (candidate.current && recovery.current?.keepGeneratedXml === undefined) {
        if (recovery.current) pdfUploadJournal(initialUser ?? "", `${path}/versions`).remove(recovery.current.id);
        void diagnosticFetch(`${path}/versions/${candidate.current}`, { method: "DELETE", keepalive: true }).catch(() => undefined);
      }
    };
  }, [initialUser, path]);

  function forgetUpload() {
    if (recovery.current) journal.remove(recovery.current.id);
    recovery.current = undefined;
    setNeedsFile(false);
    setChoiceLocked(false);
  }

  function showCandidate(version: Version) {
    if (candidate.current === version.id) return;
    candidate.current = version.id;
    setSelected(version); setReady(false); setAccepted(false);
  }

  async function finishPublished() {
    candidate.current = null;
    forgetUpload();
    setHistory(null);
    setSelected(null);
    setUncertain(false);
    setPublishUncertain(false);
    const message = t("pdfVersionPdfHasBeenReplaced");
    setMessage(message);
    await onComplete(message);
  }

  async function confirmUpload() {
    const record = recovery.current;
    if (!record || !history || !identityValid.current || uploadController.current || publishController.current || recoveryController.current) return;
    if (candidate.current && record.keepGeneratedXml === undefined) return;
    const controller = new AbortController();
    recoveryController.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(9000)]);
    try {
      const result = await readPdfUpload(uploadPath, record.id, signal);
      if (signal.aborted || !mounted.current || !identityValid.current) return;
      if (result.status === "pending") {
        setMessage(t("pdfUploadWaitingForResult"));
        return;
      }
      if (result.status === "saved" && result.body && typeof result.body === "object" && "published" in result.body && result.body.published === true) {
        await finishPublished();
        return;
      }
      const expired = result.status === "expired" || Date.now() >= record.sentAt + PDF_UPLOAD_RECOVERY_MS;
      if (expired || result.status === "conflict" || record.revision !== history.revision) {
        forgetUpload();
        candidate.current = null;
        setSelected(null);
        setUncertain(false);
        setPublishUncertain(false);
        setMessage(expired ? t("pdfUploadExpired") : uploadMessage(409, { error: "version_conflict" }));
        return;
      }
      if (result.status === "missing") {
        if (record.keepGeneratedXml !== undefined) return;
        setNeedsFile(true);
        setUncertain(false);
        setMessage(t("pdfUploadChooseAgain"));
        return;
      }
      const version = scoreVersionSummarySchema.parse(result.body && typeof result.body === "object" && "version" in result.body ? result.body.version : null);
      if (record.keepGeneratedXml !== undefined) {
        setKeepGeneratedXml(record.keepGeneratedXml);
        setChoiceLocked(true);
      }
      showCandidate(version);
      setUncertain(false);
      setPublishUncertain(false);
      setMessage(null);
    } catch { /* Retain the pending operation for the next status check. */ }
    finally { if (recoveryController.current === controller) recoveryController.current = null; }
  }

  const confirmOnConnect = useEffectEvent(() => { void confirmUpload(); });
  const historyReady = history !== null;
  useEffect(() => {
    if (!canWrite || !historyReady) return;
    const check = () => confirmOnConnect();
    check();
    window.addEventListener("online", check);
    return () => window.removeEventListener("online", check);
  }, [canWrite, historyReady]);

  const upload = async (file: File) => {
    if (!history || busy || uncertain || uploadController.current || recoveryController.current || !identityValid.current) return;
    if (!file.size || file.size > MAX_PDF_BYTES) {
      setMessage(file.size ? t("libraryFormatPdfOverMb") : t("pdfVersionPdfFileEmpty"));
      return;
    }
    const previous = needsFile ? recovery.current : undefined;
    if (previous && (previous.name !== file.name || previous.size !== file.size)) {
      setMessage(t("pdfUploadChooseAgain"));
      return;
    }
    if (previous && Date.now() >= previous.sentAt + PDF_UPLOAD_RECOVERY_MS) {
      forgetUpload();
      setMessage(t("pdfUploadExpired"));
      return;
    }
    const record = previous ?? { id: crypto.randomUUID(), name: file.name, size: file.size, sentAt: Date.now(), revision: history.revision };
    recovery.current = record;
    journal.save(record);
    setNeedsFile(false);
    const controller = new AbortController();
    uploadController.current = controller;
    const isCurrent = () => mounted.current && identityValid.current && uploadController.current === controller;
    const releaseUpdate = holdUpdate();
    const timer = window.setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
    let checkResult = false;
    setBusy(true); setMessage(null); setTransfer({ name: file.name });
    try {
      const form = new FormData(); form.set("file", file); form.set("expectedRevision", String(history.revision));
      form.set("uploadId", record.id);
      const response = await uploadPdf(uploadPath, form, controller.signal, (progress) => {
        if (isCurrent() && !controller.signal.aborted) setTransfer({ name: file.name, progress });
      });
      if (!isCurrent()) return;
      if (!response.ok && [400, 401, 403, 404, 409, 410, 413, 415, 422, 429].includes(response.status)) {
        const payload = await response.json().catch(() => null);
        if (isCurrent()) {
          forgetUpload();
          setMessage(response.status === 401 || response.status === 403 ? t("pdfVersion")
            : response.status === 429 ? t("pdfVersionRequestTooFrequentTry")
            : response.status === 410 ? t("pdfUploadExpired") : uploadMessage(response.status, payload));
        }
        return;
      }
      if (!response.ok) throw new Error("unconfirmed_upload");
      const payload = await response.json();
      const version = scoreVersionSummarySchema.parse(payload.version);
      if (!isCurrent()) return;
      showCandidate(version);
    } catch {
      if (isCurrent()) {
        checkResult = true;
        setUncertain(true);
        setMessage(t("pdfUploadWaitingForResult"));
      }
    } finally {
      window.clearTimeout(timer);
      releaseUpdate();
      if (isCurrent()) {
        setBusy(false); setTransfer(null); uploadController.current = null;
        if (checkResult) void confirmUpload();
      }
    }
  };
  const publish = async () => {
    if (!history || !selected || busy || publishUncertain || publishController.current || recoveryController.current || !identityValid.current) return;
    const controller = new AbortController(); publishController.current = controller;
    const isCurrent = () => mounted.current && identityValid.current && publishController.current === controller;
    const releaseUpdate = holdUpdate();
    const record = recovery.current;
    const keep = record?.keepGeneratedXml ?? (!history.hasGeneratedXml || keepGeneratedXml);
    if (record) {
      recovery.current = { ...record, keepGeneratedXml: keep };
      journal.save(recovery.current);
      setChoiceLocked(true);
    }
    setBusy(true); setMessage(null);
    const timer = window.setTimeout(() => controller.abort(), 9000);
    let checkResult = false;
    try {
      const response = await diagnosticFetch(`${path}/versions/${selected.id}/publish`, {
        method: "POST", signal: controller.signal, headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedRevision: history.revision,
          ...(history.hasGeneratedXml || record?.keepGeneratedXml !== undefined ? { keepGeneratedXml: keep } : {}), uploadId: record?.id }),
      });
      if (!isCurrent()) return;
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        if (!isCurrent()) return;
        if (response.status >= 500) throw new Error("unconfirmed_publish");
        if (response.status === 409) {
          setPublishUncertain(true);
        } else if (recovery.current) {
          const upload = { ...recovery.current, keepGeneratedXml: undefined };
          recovery.current = upload;
          journal.save(upload);
          setChoiceLocked(false);
        }
        setMessage(uploadMessage(response.status, body)); return;
      }
      await finishPublished();
    } catch {
      if (isCurrent() && candidate.current) {
        checkResult = true;
        setPublishUncertain(true); setMessage(t("pdfUploadWaitingForResult"));
      }
    } finally {
      window.clearTimeout(timer);
      releaseUpdate();
      if (isCurrent()) {
        setBusy(false); publishController.current = null;
        if (checkResult) void confirmUpload();
      }
    }
  };
  const currentPages = history?.versions.find((version) => version.id === history.currentVersionId)?.pageCount ?? score.currentVersion.pageCount;
  const title = t("replacePdf");
  const userChanged = Boolean(session.data?.user.id && initialUser !== session.data.user.id);
  const signedOut = !session.isPending && !session.error && !session.data?.user.id;
  if (userChanged || signedOut) return <LibraryTaskDialog title={title} onClose={onClose}><p role="alert">{t("pdfVersionLoginIdentityHasChanged")}</p></LibraryTaskDialog>;
  return <LibraryTaskDialog title={title} onClose={onClose} busy={busy}>
    <div className="pdf-version-dialog">
      {(session.isPending || session.error || !writable) && <p role="status">{t("pdfVersion2")}</p>}
      {!selected ? <label>{t(needsFile ? "pdfUploadChooseAgain" : "pdfVersionNewPdfUpMb")}<input type="file" accept="application/pdf,.pdf" disabled={!canWrite || !history || busy || uncertain}
          onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file); event.target.value = ""; }} />
      </label> : null}
      {transfer ? <>
        <p role="status">{transfer.progress?.processing ? t("pdfVersionTransferCompletedSaving") : t("attachmentUploading")}</p>
        <UploadProgressView name={transfer.name} progress={transfer.progress} />
      </> : busy ? <p role="status">{t("pdfVersionProcessing")}</p> : null}
      {selected ? <>
        <p>{t("pdfComparePageCounts", { current: currentPages, candidate: selected.pageCount })}</p>
        {selected.pageCount < currentPages ? <p role="alert">{t("pdfVersionNumberPagesReducedNotes")}</p> : null}
        <PdfVersionPreview key={selected.id} scorePath={path} choirId={choirId} scoreId={score.id} versionId={selected.id} onReady={setReady} />
        <label className="confirmation-checkbox"><input type="checkbox" checked={accepted} onChange={(event) => setAccepted(event.target.checked)} /><span>{t("pdfVersionCheckedPreviewUnderstandThat")}</span></label>
        {history?.hasGeneratedXml && <label className="confirmation-checkbox"><input type="checkbox" checked={keepGeneratedXml}
          disabled={!canWrite || busy || !history.canTrashFiles || choiceLocked} onChange={event => setKeepGeneratedXml(event.target.checked)} />
          <span>{t("pdfVersionKeepAutomaticallyGeneratedPractice")}</span></label>}
        {history?.hasGeneratedXml && <p>{t("pdfVersionNormalAttachmentsRemainUnchanged")}{!history.canTrashFiles && t("pdfVersionDeleteRestoreFilePermissions")}</p>}
        <Button className="primary-button" isDisabled={!canWrite || !ready || !accepted || busy || publishUncertain} onPress={() => void publish()}>{t("pdfVersionConfirmReplacement")}</Button>
      </> : null}
      <p>{t("pdfVersionAfterConfirmationOldPdf")}</p>
      {message ? <p role="alert">{message}</p> : null}
      {uncertain || publishUncertain ? <Button className="secondary-button" isDisabled={!canWrite || busy} onPress={() => void confirmUpload()}>{t("pdfUploadCheckResult")}</Button> : null}
    </div>
  </LibraryTaskDialog>;
}
