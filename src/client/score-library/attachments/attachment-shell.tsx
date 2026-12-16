import { useMessages } from "../../../i18n";
import { useEffect, type ReactNode } from "react";
import { Button, Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { ArrowLeft, X } from "lucide-react";
import { useExitLayer } from "../../navigation/navigation-context";
import { useUnsavedChangesGuard } from "../../settings/use-unsaved-changes";
import { FeedbackMessage } from "../../components/feedback-message";
import { useFeedbackMessage } from "../../components/use-feedback-message";
import "./attachments.css";

export function AttachmentShell({ title, subtitle, wide = false, document = false, picker = false, dirty = false, busy = false, stopWaiting, save = async () => false, discard = () => {}, blocked = false, message = null, onClose, onBack, children }: {
  title: string; subtitle: string; wide?: boolean; document?: boolean; picker?: boolean; dirty?: boolean; busy?: boolean; stopWaiting?: () => void; save?: () => Promise<boolean>; discard?: () => void;
  blocked?: boolean; message?: string | null; onClose: () => void; onBack?: () => void; children: ReactNode;
}) {
  const t = useMessages("library");
  const guard = useUnsavedChangesGuard({ dirty, save, discard, stopWaiting, saveState: { pending: busy, blocked: blocked || busy, message }, subject: t("attachmentShellAttachmentModification") });
  const close = async () => { if (!busy && await guard.confirm() === true) onClose(); };
  useExitLayer(true, "overlay", async destination => {
    if (busy) return "cancelled";
    if (destination) return true; // The form guard handles route navigation.
    if (await guard.confirm() !== true) return "cancelled";
    onClose(); return true;
  });
  return <><ModalOverlay className="modal-overlay" isOpen isDismissable={!busy} onOpenChange={open => { if (!open) void close(); }}>
    <Modal className={`app-modal attachment-modal${wide ? " attachment-modal--wide" : ""}`}><Dialog className={`app-dialog attachment-dialog${document ? " attachment-dialog--document" : ""}${picker ? " attachment-dialog--picker" : ""}`} data-update-busy={dirty || busy ? "true" : undefined}>
      <div className="attachment-heading">{onBack && <Button className="icon-button attachment-back" aria-label={t("attachmentShellReturnAttachmentType")} isDisabled={busy}
        onPress={async () => { if (await guard.confirm() === true) { discard(); onBack(); } }}><ArrowLeft size={19} /></Button>}
        <div><p>{subtitle}</p><Heading slot="title">{title}</Heading></div>
        <Button className="icon-button" aria-label={t("close")} isDisabled={busy} onPress={() => void close()}><X size={20} /></Button></div>
      {children}
      {message && <p className="form-message" role="alert">{message}</p>}
    </Dialog></Modal>
  </ModalOverlay>{guard.confirmation}</>;
}

export function AttachmentConnectionFeedback({ writable }: { writable: boolean }) {
  const t = useMessages("library");
  const feedback = useFeedbackMessage();
  const { dismiss, setMessage } = feedback;
  useEffect(() => {
    if (writable) dismiss();
    else setMessage(t("attachmentConnectionHasNotBeen"), { duration: 5000 });
  }, [writable, dismiss, setMessage, t]);
  return <FeedbackMessage feedback={feedback} closeLabel={t("attachmentCloseFeedback")} />;
}
