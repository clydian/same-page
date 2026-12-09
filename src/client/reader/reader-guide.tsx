import { useMessages } from "../../i18n";
import { ArrowDown, ArrowLeft, ArrowRight, MoveHorizontal, MoveVertical, Expand, Hand } from "lucide-react";
import { DismissButton } from "react-aria";
import { Modal, ModalOverlay } from "react-aria-components";
import { Dialog } from "../navigation/overlays";
import { PAGE_TAP_EDGE_FRACTION } from "./reader-tap-zones";

const edgeWidth = `${PAGE_TAP_EDGE_FRACTION * 100}%`;
const pageZoneColumns = `${edgeWidth} minmax(0, 1fr) ${edgeWidth}`;

export function ReaderGuide({ layout, onDismiss }: { layout: "page" | "continuous"; onDismiss(): void }) {
  const t = useMessages("reader");
  const edges = layout === "page";
  return <ModalOverlay isOpen className="reader-guide"
    onOpenChange={open => { if (!open) onDismiss(); }}
    onClick={event => {
      event.stopPropagation();
      if (event.target instanceof Element && !event.target.closest("button, summary")) onDismiss();
    }}>
    <Modal className="reader-guide__surface">
      <Dialog aria-label={t("readerGuideDialog")} className="reader-guide__content" render={props => (
        <section {...props} onKeyDown={event => {
          if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            onDismiss();
          }
        }} />
      )}>
        <header className="reader-guide__heading"><span>{t("readerGuide")}</span><span>{t("tapAnywhereToClose")}</span></header>
        <div className="reader-guide__zones" style={edges ? { gridTemplateColumns: pageZoneColumns } : undefined}>
          {edges && <div><ArrowLeft size={26} aria-hidden="true" /><strong>{t("tapLeft")}</strong><span>{t("previousInFullPage")}</span></div>}
          <div><Hand size={28} aria-hidden="true" /><strong>{edges ? t("tapCenter") : t("tapScore")}</strong><span>{t("toggleToolbar")}</span></div>
          {edges && <div><ArrowRight size={26} aria-hidden="true" /><strong>{t("tapRight")}</strong><span>{t("nextInFullPage")}</span></div>}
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
          <details className="reader-guide__detail">
            <summary>{t("keyboardEditing")}</summary>
            <p>{t("keyboardShortcuts")}</p>
          </details>
        </footer>
        <DismissButton aria-label={t("close")} onDismiss={onDismiss} />
      </Dialog>
    </Modal>
  </ModalOverlay>;
}
