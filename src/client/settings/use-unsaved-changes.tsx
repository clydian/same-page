import { useMessages } from "../../i18n";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button, Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useExitLayer } from "../navigation/navigation-context";
import { onNavigationSessionChange } from "./navigation-events";

// A manual form never submits merely because navigation was requested.
type UnsavedOptions = {
  dirty: boolean; subject?: string; save?(): Promise<boolean>; discard?(): void;
  saveState?: { blocked: boolean; pending?: boolean; message: string | null };
  stopWaiting?(): void;
};

export function useUnsavedChanges(options: UnsavedOptions) {
  return useUnsavedChangesGuard(options).confirmation;
}

type Decision = boolean | "cancelled";

export function useUnsavedChangesGuard({ dirty, save, discard, saveState, subject, stopWaiting }: UnsavedOptions) {
  const t = useMessages("library");
  const resolve = useRef<((result: Decision) => void) | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const submission = useRef<typeof resolve.current>(null);
  const [failed, setFailed] = useState(false);
  const waiting = saving || saveState?.pending;
  const recovery = !waiting && !failed && dirty && saveState?.blocked && saveState.message;
  // A form without a recovery protocol keeps its write lock. On a separate
  // exit request the user can still explicitly leave the local draft behind.
  const canLeavePending = !saving && saveState?.pending && !stopWaiting;
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => () => { resolve.current?.("cancelled"); resolve.current = null; }, []);
  const confirm = () => {
    if (resolve.current) return Promise.resolve("cancelled" as const);
    if (!dirty) return Promise.resolve(true as const);
    return new Promise<Decision>(done => {
      resolve.current = done; setFailed(false); setOpen(true);
    });
  };
  useExitLayer(dirty, "form", confirm);
  const finish = (result: Decision) => {
    setOpen(false); resolve.current?.(result); resolve.current = null;
  };
  const stay = () => {
    if (waiting) {
      stopWaiting?.();
      if (stopWaiting) submission.current = null;
      if (stopWaiting || saveState?.pending) setSaving(false);
    }
    finish("cancelled");
  };
  const sessionChanged = useEffectEvent(() => {
    if (resolve.current || (waiting && stopWaiting)) stay();
  });
  useEffect(() => onNavigationSessionChange(() => sessionChanged()), []);
  const saveAndLeave = async () => {
    const decision = resolve.current;
    if (!save || !decision || submission.current || waiting || saveState?.blocked) return;
    submission.current = decision;
    setSaving(true); setFailed(false);
    let saved = false;
    try { saved = await save(); } catch { /* Keep the draft and show the form's error. */ }
    if (submission.current !== decision) return;
    submission.current = null;
    // Only the prompt that started this save can authorize its destination.
    if (resolve.current === decision) {
      if (saved) finish(true);
      else setFailed(true);
    }
    setSaving(false);
  };
  const [title, description] = waiting ? [t("saving"), t("saveMayStillApply")]
    : recovery ? [t("useUnsavedChangesHandlingUnsavedChanges"), recovery]
    : dirty ? [t("useUnsavedChangesThereUnsavedChanges"), t("useUnsavedChangesHasNotBeenSaved", { subject: subject ?? t("useUnsavedChangesModification") })]
    : [t("useUnsavedChangesModificationsSaved"), t("useUnsavedChangesSaveHasBeenConfirmed")];
  const confirmation = <ModalOverlay className="modal-overlay" isOpen={open} isDismissable onOpenChange={value => { if (!value) stay(); }}>
    <Modal className="app-modal app-modal--compact"><Dialog className="app-dialog" aria-label={t("useUnsavedChangesHandlingUnsavedChanges")}>
      <Heading slot="title">{title}</Heading>
      {(save || waiting || recovery) && <p>{description}</p>}
      {failed && <p role="alert">{saveState?.message ?? t("useUnsavedChangesSaveHasNotBeen")}</p>}
      <div className="unsaved-actions">
        {save && !waiting && <Button className="primary-button" isDisabled={!dirty || saveState?.blocked} onPress={saveAndLeave}>{t("useUnsavedChangesSaveReturn")}</Button>}
        <Button className="secondary-button" autoFocus onPress={stay}>{waiting ? t("stopWaiting") : t("useUnsavedChangesContinueEditing")}</Button>
        {(!waiting || canLeavePending) && <Button className="unsaved-discard" onPress={() => { discard?.(); finish(true); }}>
          {canLeavePending || recovery ? t("leaveLocalDraft") : t("useUnsavedChangesAbandonModification")}
        </Button>}
      </div>
    </Dialog></Modal>
  </ModalOverlay>;
  return { confirmation, confirm };
}
