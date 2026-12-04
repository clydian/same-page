import { Download, File, Maximize, Minimize } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { requestMaterial } from "./materials-api";

const loadPdf = () => import("../score-library/attachments/pdf-preview");
const loadMarkdown = () => import("../score-library/attachments/markdown-preview");

export function MaterialFileDialog({ entry, path, onClose }: {
  entry: MaterialEntry; path: string; onClose: () => void;
}) {
  const t = useMessages("library");
  const practice = useMessages("practice");
  const reader = useMessages("reader");
  const { kind, contentType } = materialFileFormat(entry.name) ?? {};
  const isDocument = kind === "markdown" || kind === "text";
  const canPreview = Boolean(kind && (!isDocument || entry.sizeBytes <= ATTACHMENT_LIMITS.markdown));
  const [content, setContent] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const fullscreenControl = useRef<HTMLButtonElement>(null);
  const reportFailure = useCallback(() => setFailed(true), []);

  useEffect(() => {
    if (!canPreview || !contentType) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void requestMaterial(path, { signal: controller.signal }).then(response => response.blob()).then(async blob => {
      if (controller.signal.aborted) return;
      if (isDocument) {
        const bytes = await blob.arrayBuffer();
        if (!controller.signal.aborted) setContent(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } else {
        // The authenticated file endpoint serves downloads as octet streams.
        objectUrl = URL.createObjectURL(blob.slice(0, blob.size, contentType));
        setContent(objectUrl);
      }
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [canPreview, contentType, isDocument, path]);

  const cannotPreview = !canPreview || failed;
  const hasImage = kind === "image" && !cannotPreview && content !== undefined;
  const size = hasImage && fullscreen ? "fullscreen"
    : !cannotPreview && (isDocument || kind === "pdf" || kind === "image") ? "tall" : "compact";
  const fullscreenLabel = fullscreen ? reader("exitFullScreen") : practice("fullScreen");
  const downloadLabel = t("attachmentListDownload");
  const unavailable = <div className="material-file-unavailable">
    <span className="material-file-unavailable-icon"><File size={27} aria-hidden="true" /></span>
    <p role="status">{t("materials.previewUnavailable")}</p>
    <small>{formatBytes(entry.sizeBytes)}</small>
    {cannotPreview && <a className="secondary-button material-file-download-fallback" href={path} download={entry.name}>
      <Download size={16} aria-hidden="true" />{downloadLabel}
    </a>}
  </div>;
  const loading = <LoadingStatus>{t("pdfPreviewLoading")}</LoadingStatus>;
  let preview = unavailable;
  if (!cannotPreview) {
    if (content === undefined) preview = loading;
    else if (kind === "image") preview = <MaterialImagePreview key={String(fullscreen)} url={content} name={entry.name}
      fullscreen={fullscreen} openLabel={fullscreenLabel} onError={reportFailure} onOpen={() => {
        fullscreenControl.current?.focus({ preventScroll: true });
        setFullscreen(true);
      }} />;
    else if (kind === "audio") preview = <AudioPreview url={content} sizeBytes={entry.sizeBytes} label={entry.name} onError={reportFailure} />;
    else if (kind === "text") preview = <p className="material-text material-file-text">{content}</p>;
    else if (kind === "markdown") preview = <AttachmentModule load={loadMarkdown} props={{ text: content }}
      fallback={loading} failure={unavailable} />;
    else if (kind === "pdf") preview = <AttachmentModule load={loadPdf} props={{ url: content, onError: reportFailure }}
      fallback={loading} failure={unavailable} />;
  }

  return <LibraryTaskDialog title={entry.name} size={size} onClose={onClose} headerActions={!cannotPreview && <>
    {hasImage && <button type="button" className="icon-button material-file-action" ref={fullscreenControl}
      aria-label={fullscreenLabel} title={fullscreenLabel} onClick={() => setFullscreen(value => !value)}>
      {fullscreen ? <Minimize size={20} aria-hidden="true" /> : <Maximize size={20} aria-hidden="true" />}
    </button>}
    <a className="icon-button material-file-action" href={path} download={entry.name} aria-label={downloadLabel} title={downloadLabel}>
      <Download size={20} aria-hidden="true" />
    </a>
  </>}>
    <div className="material-file-preview">{preview}</div>
  </LibraryTaskDialog>;
}
