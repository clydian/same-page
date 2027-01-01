import { useMessages } from "../../i18n";
import type { ReactNode } from "react";
import { Modal, ModalOverlay } from "react-aria-components";
import { Dialog } from "../navigation/overlays";
import { LoadingStatus } from "../components/loading-status";
import { LibraryDialogHeading } from "./library-dialog-heading";
import "./library-task-dialog.css";

type TaskFrameProps = { title: string; onClose: () => void; size?: "compact" | "regular" | "tall" | "fullscreen" };

export function LibraryTaskDialog({ title, onClose, busy = false, preserveOnNavigate, size = "regular", headerActions, children }: TaskFrameProps & {
  busy?: boolean; preserveOnNavigate?: boolean; headerActions?: ReactNode; children: ReactNode;
}) {
  const close = () => { if (!busy) onClose(); };
  return <ModalOverlay className={size === "fullscreen" ? "modal-overlay library-task-overlay--fullscreen" : "modal-overlay"} isOpen isDismissable={!busy} isKeyboardDismissDisabled={busy} onOpenChange={open => { if (!open) close(); }}>
    <Modal className="app-modal"><Dialog className={`app-dialog library-task-dialog library-task-dialog--${size}`} exitDisabled={busy} preserveOnNavigate={!busy && preserveOnNavigate}>
      <LibraryDialogHeading title={title} close={close} actions={headerActions} />
      <div className="library-task-dialog__body">{children}</div>
    </Dialog></Modal>
  </ModalOverlay>;
}

export function LibraryTaskLoading(props: TaskFrameProps) {
  const t = useMessages("library");
  return <LibraryTaskDialog {...props}><LoadingStatus>{t("libraryExportPreparing")}</LoadingStatus></LibraryTaskDialog>;
}
