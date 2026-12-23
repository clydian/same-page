import { useMessages } from "../../i18n";
import { FREE_TRIAL_DRIVE_LIMITS } from "../../shared/free-trial-drive";
import { defaultSharedLayers, MAX_INITIAL_SHARED_LAYERS } from "../../shared/annotations";
import { ViewSelector } from "../components/view-selector";
import { ArrowLeft, Plus, X } from "lucide-react";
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
  const [template, setTemplate] = useState<"satb" | "custom">("satb");
  const [layers, setLayers] = useState([{ id: 0, name: "" }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const { replaceRoot } = useAppNavigation();
  const openDrive = useEffectEvent((path: string) => {
    if (replaceEntry) replaceRoot(path);
    else void navigate(path);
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
        body: JSON.stringify({ name, displayName,
          sharedLayerNames: template === "custom" ? layers.map(layer => layer.name.trim()) : undefined,
        }) });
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
          <div className="create-layers">
            <div className="create-layer-choice">
              <strong>{library("sharedLayers")}</strong>
              <ViewSelector<"satb" | "custom"> label={library("sharedLayers")} value={template} onChange={setTemplate}
                disabled={busy} options={[{ id: "satb", label: "SATB" }, { id: "custom", label: t("create.custom") }]} />
            </div>
            {template === "satb" ? <span>{defaultSharedLayers.map(layer => layer.name).join(" · ")}</span> : <>
              {layers.map(({ id, name }, index) => (
                <div className="create-layer-row" key={id}>
                  <input aria-label={t("create.layerName", { index: index + 1 })} placeholder={library("sharedLayerManagementNewSharedLayerName")}
                    required pattern=".*\S.*" maxLength={60} disabled={busy} value={name}
                    onChange={event => setLayers(layers.map(layer => layer.id === id ? { id, name: event.target.value } : layer))} />
                  {layers.length > 1 && <Button className="icon-button" isDisabled={busy}
                    aria-label={library("sharedLayerManagementDelete", { name: name.trim() || String(index + 1) })}
                    onPress={() => setLayers(layers.filter(layer => layer.id !== id))}><X size={18} /></Button>}
                </div>
              ))}
              <Button className="text-button" isDisabled={busy || layers.length >= MAX_INITIAL_SHARED_LAYERS}
                onPress={() => setLayers([...layers, { id: layers[layers.length - 1].id + 1, name: "" }])}>
                <Plus size={16} />{library("sharedLayerManagementAddedNewSharingLayer")}
              </Button>
            </>}
            <small>{t("create.layersHint")}</small>
          </div>
          <p className="create-drive-terms">{t("create.terms")}</p>
          <details className="create-drive-rules"><summary>{t("create.rules")}</summary>
            <p>{t("create.ownerHint", FREE_TRIAL_DRIVE_LIMITS)}</p>
            <p>{t("create.retention")}</p>
          </details>
          {(uncertain || error) && <p role="alert">{uncertain ? t("create.uncertain") : error}</p>}
          <div className="create-drive-actions">
            <Button className="secondary-button" onPress={() => { if (busy) stopWaiting(); else if (onBack) onBack(); else onOpenChange(false); }}>{busy ? library("stopWaiting") : t("create.cancel")}</Button>
            <Button className="primary-button" type="submit" isDisabled={busy || uncertain}>{busy ? t("create.working") : t("create.submit")}</Button>
          </div>
        </Form>
      </Dialog></Modal>
    </ModalOverlay>;
}
