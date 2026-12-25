import { useEffect, useRef, useState } from "react";
import { Button, Modal, ModalOverlay } from "react-aria-components";
import { useMessages } from "../../i18n";
import type { AnnotationLayerSummary } from "../../shared/annotations";
import { privateCopyId } from "../annotations/annotation-state";
import { Dialog } from "../navigation/overlays";
import type { LocalAnnotationRecord } from "../platform/local-database";
import type { LocalWorkspace } from "../platform/local-workspace";
import { privateTarget, resolvePausedNotes } from "./paused-notes";

type Props = {
  workspace: LocalWorkspace;
  notes: LocalAnnotationRecord[];
  layers: AnnotationLayerSummary[];
  online: boolean;
  onClose(): void;
  onLater(): void;
  onManage(): void;
};

export function PausedNotesDialog({ workspace, notes, layers, online, onClose, onLater, onManage }: Props) {
  const t = useMessages("reader");
  const targets = layers.filter(privateTarget);
  const [selected, setTarget] = useState<string>();
  const target = targets.find(layer => layer.id === selected)?.id ?? targets[0]?.id;
  const [discarding, setDiscarding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<"layerRefreshed" | "resolveConflictFailed">();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const copyable = notes.filter(note => note.payload && !note.deleted);
  const sources = new Set(notes.map(note => layers.find(layer => layer.id === note.layerId)?.name ?? t("theOriginalLayerIsUnavailable")));
  const resolve = async (destination: string | null) => {
    if (active.current || !online) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setFailed(undefined);
    try {
      await resolvePausedNotes(workspace, destination ? copyable : notes, destination,
        AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]));
      if (!controller.signal.aborted) onClose();
    } catch (error) {
      if (!controller.signal.aborted) setFailed(error instanceof Error && error.message === "private_layer_unavailable" ? "layerRefreshed" : "resolveConflictFailed");
    } finally {
      active.current = null;
      setBusy(false);
    }
  };

  return <ModalOverlay className="modal-overlay conflict-backdrop" isOpen isDismissable={!busy} isKeyboardDismissDisabled={busy}
    onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <Modal className="conflict-modal paused-notes-modal">
      <Dialog className="conflict-dialog" aria-label={t("noteSync")} exitDisabled={busy}>
        <header className="conflict-header"><h2>{t("noteSync")}</h2><span>{t("selectedNotesCount", { count: notes.length })}</span></header>
        <p>{[...sources].join(" · ")}</p>
        {discarding ? <>
          <p>{t("discardPausedConfirm", { count: notes.length })}</p>
          <div className="conflict-footer">
            <Button className="secondary-button" isDisabled={busy} onPress={() => setDiscarding(false)}>{t("cancel")}</Button>
            <Button className="primary-button" isDisabled={busy || !online} onPress={() => void resolve(null)}>{t("confirmResolution")}</Button>
          </div>
        </> : <>
          <p>{notes.some(privateCopyId) ? t("syncPausedSummary", { permissionErrorCount: notes.length }) : t("layerUnavailableForEditing")}</p>
          {copyable.length > 0 && (targets.length ? <>
            <label>{t("personalOnly")}
              <select value={target ?? ""} disabled={busy} onChange={event => setTarget(event.target.value)}>
                {targets.map(layer => <option key={layer.id} value={layer.id}>{layer.name}</option>)}
              </select>
            </label>
            <Button className="primary-button" isDisabled={busy || !online || !targets.some(layer => layer.id === target)}
              onPress={() => void resolve(target!)}>{t("savePrivate", { count: copyable.length })}</Button>
          </> : <Button className="secondary-button" onPress={onManage}>{t("createPersonalLayer")}</Button>)}
          {copyable.length !== notes.length && <p>{t("pausedDeletes")}</p>}
          <div className="conflict-footer">
            <Button className="secondary-button" isDisabled={busy} onPress={() => setDiscarding(true)}>{t("discardPaused")}</Button>
            <Button className="secondary-button" isDisabled={busy} onPress={onLater}>{t("resolveLater")}</Button>
          </div>
        </>}
        {!online && <p role="status">{t("syncWhenOnline")}</p>}
        {busy && <p role="status">{t("processing")}</p>}
        {failed && <p role="alert">{t(failed)}</p>}
      </Dialog>
    </Modal>
  </ModalOverlay>;
}
