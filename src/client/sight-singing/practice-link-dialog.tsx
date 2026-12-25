import { useId, useRef, useState } from "react";
import { Button, Heading, Input, Modal, ModalOverlay } from "react-aria-components";
import { useNavigate } from "react-router-dom";
import { useMessages } from "../../i18n";
import { Dialog } from "../navigation/overlays";
import { receivedPracticePath } from "./received-link";

export default function PracticeLinkDialog({ invalid, onClose }: { invalid: boolean; onClose(): void }) {
  const t = useMessages("practice");
  const navigate = useNavigate();
  const field = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [error, setError] = useState(invalid);

  return <ModalOverlay className="modal-overlay" isOpen isDismissable onOpenChange={open => { if (!open) onClose(); }}>
    <Modal className="app-modal app-modal--compact"><Dialog className="app-dialog">
      <Heading slot="title">{t("openLink")}</Heading>
      <form className="entry-form dialog-form" autoComplete="off" onSubmit={event => {
        event.preventDefault();
        const input = field.current!;
        const path = receivedPracticePath([input.value], window.location.origin);
        if (path) void navigate(path);
        else {
          setError(true);
          input.focus();
          input.select();
        }
      }}>
        <Input ref={field} autoFocus inputMode="url" enterKeyHint="go" autoCapitalize="none" spellCheck={false} autoCorrect="off"
          aria-label={t("pasteLink")} placeholder={t("pasteLink")} onChange={() => setError(false)}
          aria-invalid={error} aria-describedby={error ? errorId : undefined} />
        {error && <span id={errorId} role="alert">{t("invalidLink")}</span>}
        <div className="dialog-actions">
          <Button className="secondary-button" onPress={onClose}>{t("cancel")}</Button>
          <Button className="primary-button" type="submit">{t("openExercise")}</Button>
        </div>
      </form>
    </Dialog></Modal>
  </ModalOverlay>;
}
