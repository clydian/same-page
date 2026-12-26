import { AudioOfflineFeedback } from "../components/audio-offline-feedback";
import { Download, File } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { useMessages } from "../../i18n";
import { ATTACHMENT_LIMITS } from "../../shared/attachments";
import type { MaterialEntry } from "../../shared/drive-materials";
import { LoadingStatus } from "../components/loading-status";
import { AttachmentModule } from "../score-library/attachments/attachment-module";
import AudioPreview from "../score-library/attachments/audio-preview";
import "../score-library/attachments/attachments.css";
import { formatBytes } from "../score-library/library-format";
import { LibraryTaskDialog } from "../score-library/library-task-dialog";
import { MaterialImagePreview } from "./material-image-preview";
import { materialFileFormat } from "./material-file-format";
import { MaterialRequestError } from "./materials-api";
import { readMaterialPreview } from "./materials-cache";
import { connections, connectionUrl } from "../connection/connection";

const loadPdf = () => import("../score-library/attachments/pdf-preview");
const loadMarkdown = () => import("../score-library/attachments/markdown-preview");

export function MaterialFileDialog({ entry, path, choirId, userId, sessionId, online, directoryReady, onDenied, onClose }: {
  entry: MaterialEntry; path: string; choirId: string; userId: string; sessionId: string | null; online: boolean;
  directoryReady: boolean; onDenied(status: number): void; onClose(): void;
}) {
  const t = useMessages("library");
  const { kind, contentType } = materialFileFormat(entry.name) ?? {};
  const isDocument = kind === "markdown" || kind === "text";
  const canPreview = Boolean(kind && (!isDocument || entry.sizeBytes <= ATTACHMENT_LIMITS.markdown));
  const [content, setContent] = useState<string>();
  const [blobUrl, setBlobUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [audioOffline, setAudioOffline] = useState(false);
  const [denied, setDenied] = useState(false);
  const [preferNetwork] = useState(online);
  const reportDenial = useEffectEvent(onDenied);
  const reportFailure = useCallback(() => setFailed(true), []);

  useEffect(() => {
    if (!canPreview || !contentType) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    const show = async (blob: Blob | null) => {
      if (controller.signal.aborted || objectUrl) return;
      if (!blob) {
        if (kind === "audio" && navigator.onLine === false) setAudioOffline(true);
        else setFailed(true);
        return;
      }
      objectUrl = URL.createObjectURL(blob.slice(0, blob.size, contentType));
      setBlobUrl(objectUrl);
      if (isDocument) {
        const bytes = await blob.arrayBuffer();
        if (!controller.signal.aborted) setContent(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } else {
        setContent(objectUrl);
      }
    };
    void readMaterialPreview(userId, choirId, entry, path, preferNetwork, controller.signal, { sessionId, show }).then(show).catch(error => {
      if (controller.signal.aborted) return;
      if (error instanceof MaterialRequestError && [401, 403, 404].includes(error.status)) {
        setDenied(true);
        if (error.confirmedDenial) reportDenial(error.status);
      }
      setFailed(true);
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [canPreview, choirId, contentType, entry, isDocument, kind, path, preferNetwork, sessionId, userId]);

  const cannotPreview = !canPreview || failed;
  const size = cannotPreview ? "compact"
    : kind === "image" ? "fullscreen"
    : isDocument || kind === "pdf" ? "tall" : "compact";
  const downloadLabel = t("attachmentListDownload");
  useSyncExternalStore(connections.subscribe, connections.getSnapshot);
  const downloadUrl = denied || !directoryReady ? undefined : online ? connectionUrl(path) : blobUrl;
  if (audioOffline) return <AudioOfflineFeedback onDismiss={onClose} />;
  if (kind === "audio" && !preferNetwork && !content && !cannotPreview) return null;
  const unavailable = <div className="material-file-unavailable">
    <span className="material-file-unavailable-icon"><File size={27} aria-hidden="true" /></span>
    <p role="status">{t("materials.previewUnavailable")}</p>
    <small>{formatBytes(entry.sizeBytes)}</small>
    {cannotPreview && downloadUrl && <a className="secondary-button material-file-download-fallback" href={downloadUrl} download={entry.name}>
      <Download size={16} aria-hidden="true" />{downloadLabel}
    </a>}
  </div>;
  const loading = <LoadingStatus>{t("pdfPreviewLoading")}</LoadingStatus>;
  let preview = unavailable;
  if (!cannotPreview) {
    if (content === undefined) preview = loading;
    else if (kind === "image") preview = <MaterialImagePreview url={content} name={entry.name} onError={reportFailure} />;
    else if (kind === "audio") preview = <AudioPreview url={content} sizeBytes={entry.sizeBytes} label={entry.name} onError={reportFailure} />;
    else if (kind === "text") preview = <p className="material-text material-file-text">{content}</p>;
    else if (kind === "markdown") preview = <AttachmentModule load={loadMarkdown} props={{ text: content }}
      fallback={loading} failure={unavailable} />;
    else if (kind === "pdf") preview = <AttachmentModule load={loadPdf} props={{ url: content, onError: reportFailure }}
      fallback={loading} failure={unavailable} />;
  }

  return <LibraryTaskDialog title={entry.name} size={size} onClose={onClose} headerActions={!cannotPreview && downloadUrl &&
    <a className="icon-button material-file-action" href={downloadUrl} download={entry.name} aria-label={downloadLabel} title={downloadLabel}>
      <Download size={20} aria-hidden="true" />
    </a>
  }>
    <div className="material-file-preview">{preview}</div>
  </LibraryTaskDialog>;
}
