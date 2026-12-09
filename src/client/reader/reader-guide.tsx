import { useMessages } from "../../i18n";
import { ArrowDown, ArrowLeft, ArrowRight, MoveHorizontal, MoveVertical, Expand, Hand } from "lucide-react";
import { Button, Modal, ModalOverlay } from "react-aria-components";
import { Dialog } from "../navigation/overlays";
import { PAGE_TAP_EDGE_FRACTION } from "./reader-tap-zones";

const edgeWidth = `${PAGE_TAP_EDGE_FRACTION * 100}%`;
const pageZoneColumns = `${edgeWidth} minmax(0, 1fr) ${edgeWidth}`;

export function ReaderGuide({ layout, onDismiss }: { layout: "page" | "continuous"; onDismiss(): void }) {
  const t = useMessages("reader");
  const edges = layout === "page";
  return <ModalOverlay isOpen className="reader-guide"
    onOpenChange={open => { if (!open) onDismiss(); }}
    onClick={event => { event.stopPropagation(); onDismiss(); }}>
    <Modal className="reader-guide__surface">
      <Dialog aria-label={t("readerGuideDialog")} className="reader-guide__content">
        <header className="reader-guide__heading"><span>{t("readerGuide")}</span><Button autoFocus onPress={onDismiss}>{t("tapAnywhereToClose")}</Button></header>
        <div className="reader-guide__zones" style={edges ? { gridTemplateColumns: pageZoneColumns } : undefined}>
          {edges && <div><ArrowLeft size={26} aria-hidden="true" /><strong>{t("tapLeft", { width: PAGE_TAP_EDGE_FRACTION })}</strong><span>{t("previousInFullPage")}</span></div>}
          <div><Hand size={28} aria-hidden="true" /><strong>{edges ? t("tapCenter", { width: 1 - 2 * PAGE_TAP_EDGE_FRACTION }) : t("tapScore")}</strong><span>{t("toggleToolbar")}</span></div>
          {edges && <div><ArrowRight size={26} aria-hidden="true" /><strong>{t("tapRight", { width: PAGE_TAP_EDGE_FRACTION })}</strong><span>{t("nextInFullPage")}</span></div>}
        </div>
        <div className="reader-guide__gestures">
          {layout === "page" && <span><MoveHorizontal size={19} aria-hidden="true" /><strong>{t("swipeHorizontally")}</strong>{t("turnPages")}</span>}
          <span><Expand size={19} aria-hidden="true" /><strong>{t("doubleTapScore")}</strong>{t("zoomOrReset")}</span>
          {layout === "continuous"
            ? <span><MoveVertical size={19} aria-hidden="true" /><strong>{t("swipeVertically")}</strong>{t("scrollContinuously")}</span>
            : <span><ArrowDown size={19} aria-hidden="true" /><strong>{t("swipeDownFullPage")}</strong>{t("closeSheetMusic")}</span>}
        </div>
        <footer className="reader-guide__footer">
          {layout === "continuous" && <p className="reader-guide__detail">{t("continuousZoomHelp")}</p>}
          {layout === "page" && <p className="reader-guide__detail">{t("pagedZoomHelp")}</p>}
          <p className="reader-guide__detail"><strong>{t("keyboardEditing")}</strong> {t("keyboardShortcuts")}</p>
        </footer>
      </Dialog>
    </Modal>
  </ModalOverlay>;
}
