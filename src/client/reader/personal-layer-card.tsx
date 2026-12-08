import { Ellipsis, Pencil, Trash2, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLongPress } from "react-aria";
import { Button, DialogTrigger, Heading, Modal, ModalOverlay, Switch } from "react-aria-components";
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
  const [name, setName] = useState(layer.name);
  const [action, setAction] = useState<"actions" | "rename" | "delete" | null>(null);
  const actionsButton = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const cancelDeletion = useRef<HTMLButtonElement>(null);
  const { longPressProps } = useLongPress({
    isDisabled: !canManage || blocked,
    pointerType: "touch",
    onLongPress: () => {
      actionsButton.current?.focus({ preventScroll: true });
      setAction("actions");
    },
  });

  useLayoutEffect(() => {
    if (action === "rename") nameInput.current?.focus();
    if (action === "delete") cancelDeletion.current?.focus();
  }, [action]);

  return <article className="personal-layer-card">
    <div className="personal-layer-card__heading">
      <div className="personal-layer-identity" {...longPressProps}>
        <strong>{layer.name}</strong>
        <p className="personal-layer-audience">{localExperience ? t("browserOnly") : layer.sharing ? t("visibleToDriveMembers") : t("visibleOnlyToYou")}</p>
      </div>
      {canManage && <DialogTrigger isOpen={action !== null} onOpenChange={open => {
        if (open) setAction("actions");
        else if (!pending) setAction(null);
      }}>
        <Button ref={actionsButton} className="personal-layer-more" aria-label={t("namedLayerActions", { name: layer.name })} isDisabled={blocked}>
          <Ellipsis size={20} aria-hidden="true" />
        </Button>
        <ModalOverlay className="modal-overlay personal-layer-overlay" isDismissable={!pending} isKeyboardDismissDisabled={pending}>
          <Modal className="app-modal personal-layer-sheet">
            <Dialog className="app-dialog" exitDisabled={pending}>{({ close }) => <>
              <div className="dialog-heading">
                <Heading slot="title">{action === "rename" ? t("renameNamedLayer", { name: layer.name })
                  : action === "delete" ? t("deleteLayerTitle") : layer.name}</Heading>
                <Button className="personal-layer-sheet-close" isDisabled={pending} aria-label={t("close")} onPress={close}>
                  <X size={20} aria-hidden="true" />
                </Button>
              </div>
              {action === "actions" && <div className="personal-layer-sheet-actions">
                <Button aria-label={t("renameNamedLayer", { name: layer.name })} onPress={() => { setName(layer.name); setAction("rename"); }}>
                  <Pencil size={18} aria-hidden="true" />{t("rename")}
                </Button>
                <Button className="personal-layer-action--delete" aria-label={t("deleteNamedLayer", { name: layer.name })} onPress={() => setAction("delete")}>
                  <Trash2 size={18} aria-hidden="true" />{t("delete")}
                </Button>
              </div>}
              {action === "rename" && <form className="personal-layer-rename" onSubmit={event => {
                event.preventDefault();
                void onChange({ name: name.trim() }).then(saved => { if (saved) setAction(null); });
              }}>
                <input ref={nameInput} aria-label={t("layerNameField", { name: layer.name })} maxLength={60} required value={name}
                  onChange={event => setName(event.target.value)} />
                {feedback}
                <div className="settings-actions">
                  <Button className="secondary-button" isDisabled={pending} onPress={close}>{t("cancel")}</Button>
                  <button className="primary-button" disabled={blocked || !name.trim()}>{t("saveName")}</button>
                </div>
              </form>}
              {action === "delete" && <>
                <p>{t("deleteLayerConfirmation", { name: layer.name })}</p>
                {feedback}
                <div className="settings-actions">
                  <Button ref={cancelDeletion} className="secondary-button" isDisabled={pending} onPress={close}>{t("cancel")}</Button>
                  <Button className="primary-button destructive-button" isDisabled={blocked} onPress={async () => {
                    if (await onChange({ action: "delete" })) setAction(null);
                  }}>{t("confirmDeletion")}</Button>
                </div>
              </>}
            </>}</Dialog>
          </Modal>
        </ModalOverlay>
      </DialogTrigger>}
    </div>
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
    {action !== "rename" && action !== "delete" && feedback}
    {preferenceFeedback}
  </article>;
}
