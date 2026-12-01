import { useEffect, useState } from "react";
import { useMessages } from "../../i18n";
import { LoadingStatus } from "../components/loading-status";
import AttachmentPdfPreview from "../score-library/attachments/pdf-preview";
import "../score-library/attachments/attachments.css";
import { requestMaterial } from "./materials-api";

export default function MaterialPdfPreview({ path }: { path: string }) {
  const t = useMessages("library");
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void requestMaterial(path, { signal: controller.signal }).then(response => response.blob()).then(blob => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
      setUrl(objectUrl);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path]);
  if (failed) return <p role="alert">{t("pdfPreviewPdfCannotPreviewedMoment")}</p>;
  return url ? <AttachmentPdfPreview url={url} /> : <LoadingStatus>{t("pdfPreviewLoading")}</LoadingStatus>;
}
