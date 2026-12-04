import { Download, File } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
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
  const { kind, contentType } = materialFileFormat(entry.name) ?? {};
  const isDocument = kind === "markdown" || kind === "text";
  const canPreview = Boolean(kind && (!isDocument || entry.sizeBytes <= ATTACHMENT_LIMITS.markdown));
  const [content, setContent] = useState<string>();
  const [failed, setFailed] = useState(false);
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
  const size = cannotPreview ? "compact"
    : kind === "image" ? "fullscreen"
    : isDocument || kind === "pdf" ? "tall" : "compact";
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
    else if (kind === "image") preview = <MaterialImagePreview url={content} name={entry.name} onError={reportFailure} />;
    else if (kind === "audio") preview = <AudioPreview url={content} sizeBytes={entry.sizeBytes} label={entry.name} onError={reportFailure} />;
    else if (kind === "text") preview = <p className="material-text material-file-text">{content}</p>;
    else if (kind === "markdown") preview = <AttachmentModule load={loadMarkdown} props={{ text: content }}
      fallback={loading} failure={unavailable} />;
    else if (kind === "pdf") preview = <AttachmentModule load={loadPdf} props={{ url: content, onError: reportFailure }}
      fallback={loading} failure={unavailable} />;
  }

  return <LibraryTaskDialog title={entry.name} size={size} onClose={onClose} headerActions={!cannotPreview &&
    <a className="icon-button material-file-action" href={path} download={entry.name} aria-label={downloadLabel} title={downloadLabel}>
      <Download size={20} aria-hidden="true" />
    </a>
  }>
    <div className="material-file-preview">{preview}</div>
  </LibraryTaskDialog>;
}
