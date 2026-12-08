import { Ellipsis } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button, Heading, Modal, ModalOverlay, Switch } from "react-aria-components";
import { useMessages } from "../../i18n";
import type { AnnotationLayerSummary } from "../../shared/annotations";
import { Dialog } from "../navigation/overlays";
import type { PersonalLayerChange } from "./use-personal-layer-management";

export function PersonalLayerCard({ layer, canManage, localExperience, pending, blocked, feedback, preferenceFeedback, onChange, onSubscribe }: {
  layer: AnnotationLayerSummary;
  canManage: boolean;
  localExperience: boolean;
  pending: boolean;
  blocked: boolean;
  feedback: ReactNode;
  preferenceFeedback: ReactNode;
  onChange(change: PersonalLayerChange): Promise<boolean>;
  onSubscribe(subscribed: boolean): void;
}) {
  const t = useMessages("reader");
  const actionsId = useId();
  const [name, setName] = useState(layer.name);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const toolsButton = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const restoreToolsFocus = useRef(false);
  useLayoutEffect(() => {
    if (renaming) nameInput.current?.focus();
  }, [renaming]);

  useLayoutEffect(() => {
    if (renaming || pending || !restoreToolsFocus.current) return;
    restoreToolsFocus.current = false;
    if (!blocked) toolsButton.current?.focus({ preventScroll: true });
  }, [blocked, pending, renaming]);

  const closeRename = () => {
    restoreToolsFocus.current = true;
    setRenaming(false);
  };

  return <article className="personal-layer-card">
    <div className="personal-layer-card__heading">
      <div>
        <strong>{layer.name}</strong>
        <p className="personal-layer-audience">{localExperience ? t("browserOnly") : layer.sharing ? t("visibleToDriveMembers") : t("visibleOnlyToYou")}</p>
      </div>
      {canManage && <Button ref={toolsButton} className="personal-layer-tools personal-layer-tools--row"
        aria-label={t("namedLayerTools", { name: layer.name })} aria-expanded={toolsOpen} aria-controls={actionsId}
        isDisabled={blocked || renaming || confirming} onPress={() => setToolsOpen(open => !open)}>
        <Ellipsis size={20} aria-hidden="true" />
      </Button>}
    </div>
    {canManage && <div id={actionsId} hidden={!toolsOpen} className="personal-layer-actions">
      <Button aria-label={t("renameNamedLayer", { name: layer.name })} isDisabled={blocked}
        onPress={() => { setToolsOpen(false); setName(layer.name); setRenaming(true); }}>{t("rename")}</Button>
      <Button className="personal-layer-action--delete" aria-label={t("deleteNamedLayer", { name: layer.name })} isDisabled={blocked}
        onPress={() => setConfirming(true)}>{t("delete")}</Button>
    </div>}
    <div className="personal-layer-card__controls">
      <label className="personal-layer-visibility">
        <input aria-label={t("showNamedLayer", { name: layer.name })} checked={layer.subscribed} type="checkbox"
          onChange={event => onSubscribe(event.target.checked)} />
        <span>{t("show")}</span>
      </label>
      {canManage && <Switch className="personal-layer-share" aria-label={t("shareNamedLayer", { name: layer.name })}
        aria-description={t("layerSharingDescription")} isSelected={!!layer.sharing} isDisabled={blocked || !layer.canShare}
        onChange={sharing => void onChange({ sharing })}>
        <span className="personal-layer-share-track" aria-hidden="true" /><span>{t("share")}</span>
      </Switch>}
    </div>
    {canManage && renaming && <form className="personal-layer-rename" onSubmit={event => {
      event.preventDefault();
      void onChange({ name: name.trim() }).then(saved => { if (saved) closeRename(); });
    }}>
      <input ref={nameInput} aria-label={t("layerNameField", { name: layer.name })} maxLength={60} required value={name}
        onChange={event => setName(event.target.value)} onKeyDown={event => {
          if (event.key === "Escape" && !pending) {
            event.stopPropagation();
            closeRename();
          }
        }} />
      <button disabled={blocked || !name.trim()}>{t("saveName")}</button>
      <Button isDisabled={pending} onPress={closeRename}>{t("cancel")}</Button>
    </form>}
    {!confirming && feedback}
    {preferenceFeedback}
    {canManage && confirming && <ModalOverlay className="modal-overlay" isOpen isDismissable={!pending}
      onOpenChange={open => { if (!open && !pending) setConfirming(false); }}>
      <Modal className="app-modal app-modal--compact"><Dialog className="app-dialog" exitDisabled={pending}>
        <Heading slot="title">{t("deleteLayerTitle")}</Heading>
        <p>{t("deleteLayerConfirmation", { name: layer.name })}</p>
        {feedback}
        <div className="settings-actions">
          <Button className="secondary-button" autoFocus isDisabled={pending} onPress={() => setConfirming(false)}>{t("cancel")}</Button>
          <Button className="primary-button destructive-button" isDisabled={blocked} onPress={async () => {
            if (await onChange({ action: "delete" })) setConfirming(false);
          }}>{t("confirmDeletion")}</Button>
        </div>
      </Dialog></Modal>
    </ModalOverlay>}
  </article>;
}
