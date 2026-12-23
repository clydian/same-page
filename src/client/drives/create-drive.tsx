import { useMessages } from "../../i18n";
import { FREE_TRIAL_DRIVE_LIMITS } from "../../shared/free-trial-drive";
import { ArrowLeft } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button, Form, Heading, Input, Label, Modal, ModalOverlay, TextField } from "react-aria-components";
import { useNavigate } from "react-router-dom";
import { Dialog } from "../navigation/overlays";
import { useAppNavigation } from "../navigation/navigation-context";
import { diagnosticFetch } from "../diagnostics/diagnostics";
import { onNavigationSessionChange } from "../settings/navigation-events";
import { trialMessage } from "./trial-messages";

export function CreateDriveDialog({ userId, open, onOpenChange, onBack, replaceEntry = false }: {
  userId: string; open: boolean; onOpenChange(open: boolean): void; onBack?(): void; replaceEntry?: boolean;
}) {
  const t = useMessages("entry");
  const library = useMessages("library");
  const request = useRef<AbortController | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [destination, setDestination] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const { replaceRoot } = useAppNavigation();
  const openDrive = useEffectEvent((path: string) => {
    // Only this creation visit should open setup, never a reload or a shared URL.
    const state = { setupOwner: userId, setupDocument: performance.timeOrigin };
    if (replaceEntry) replaceRoot(path, { state });
    else void navigate(path, { state });
  });
  useEffect(() => {
    if (destination && !open && !busy) openDrive(destination);
  }, [destination, open, busy]);
  async function create() {
    if (request.current || uncertain) return;
    const controller = request.current = new AbortController();
    setBusy(true); setError(null);
    try {
      const response = await diagnosticFetch("/api/choirs", { method: "POST", signal: controller.signal,
        headers: { "content-type": "application/json", "x-same-page-owner-user-id": userId },
        body: JSON.stringify({ name, displayName }) });
      const payload = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) { setError(trialMessage(payload.error)); return; }
      onOpenChange(false);
      setDestination(`/choirs/${payload.choirId}`);
    } catch { if (!controller.signal.aborted) setUncertain(true); }
    finally { request.current = null; if (!controller.signal.aborted) setBusy(false); }
  }
  function stopWaiting() {
    if (!request.current) return;
    request.current.abort();
    setUncertain(true); setBusy(false);
  }
  useEffect(() => {
    const unsubscribe = onNavigationSessionChange(stopWaiting);
    return () => { unsubscribe(); request.current?.abort(); };
  }, []);
  return <ModalOverlay className="modal-overlay" isOpen={open} isDismissable={!busy} isKeyboardDismissDisabled={busy} onOpenChange={open => { if (!open && onBack) onBack(); else onOpenChange(open); }}>
      <Modal className="app-modal"><Dialog className="app-dialog create-drive-dialog" exitDisabled={busy}>
        <div className={onBack ? "dialog-heading dialog-heading--back" : "dialog-heading"}>
          {onBack && <Button className="icon-button" aria-label={t("create.back")} isDisabled={busy} onPress={onBack}><ArrowLeft size={20} aria-hidden="true" /></Button>}
          <Heading slot="title">{t("drive.create")}</Heading>
        </div>
        <p className="create-drive-limits">{t("create.capacity", FREE_TRIAL_DRIVE_LIMITS)}</p>
        <Form className="entry-form" onSubmit={event => { event.preventDefault(); void create(); }}>
          <TextField isRequired maxLength={100} value={name} onChange={setName}><Label>{t("create.name")}</Label><Input autoFocus /></TextField>
          <TextField isRequired maxLength={40} value={displayName} onChange={setDisplayName}><Label>{t("create.displayName")}</Label><Input /></TextField>
          <p className="create-drive-terms">{t("create.terms")}</p>
          <details className="create-drive-rules"><summary>{t("create.rules")}</summary>
            <p>{t("create.ownerHint", FREE_TRIAL_DRIVE_LIMITS)}</p>
            <p>{t("create.retention")}</p>
          </details>
          {(uncertain || error) && <p role="alert">{uncertain ? t("create.uncertain") : error}</p>}
          <Button className="primary-button" type="submit" isDisabled={busy || uncertain}>{busy ? t("create.working") : t("create.submit")}</Button>
          <Button className="secondary-button" onPress={() => { if (busy) stopWaiting(); else if (onBack) onBack(); else onOpenChange(false); }}>{busy ? library("stopWaiting") : t("create.cancel")}</Button>
        </Form>
      </Dialog></Modal>
    </ModalOverlay>;
}
