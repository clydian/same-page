import { FileText, LoaderCircle } from "lucide-react";

export function PdfFileIcon({ opening = false }: { opening?: boolean }) {
  return <span className="file-type-icon file-type-icon--document" aria-hidden="true">
    {opening ? <LoaderCircle size={19} className="prepared-score-spinner" /> : <FileText size={19} />}
  </span>;
}
