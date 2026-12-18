import { Plus, RotateCcw, X } from "lucide-react";
import { useCallback, useId, useState } from "react";
import { Button, DialogTrigger, Heading, Modal, ModalOverlay, Tab, TabList, TabPanel, Tabs } from "react-aria-components";
import { Link } from "react-router-dom";
import { useMessages } from "../../i18n";
import type { AnnotationLayerSummary } from "../../shared/annotations";
import { GUEST_NOTE_LAYER_ID, isLocalExperience } from "../annotations/guest-notes";
import { loginHref } from "../auth/login-return";
import { Dialog } from "../navigation/overlays";
import type { LocalWorkspace } from "../platform/local-workspace";
import { useInputVisibility } from "../platform/use-input-visibility";
import { PersonalLayerCard } from "./personal-layer-card";
import { groupReaderLayers } from "./reader-layer-groups";
import { usePersonalLayerManagement } from "./use-personal-layer-management";
import { useScoreReadingPreferences } from "./use-reading-preferences";
import "./reader-ux.css";

type PreferenceChange = { layer: AnnotationLayerSummary; subscribed?: boolean | null; colorOverride?: string | null };

type ReaderLayerPanelProps = {
  workspace: LocalWorkspace;
  layers: AnnotationLayerSummary[];
  signedIn: boolean;
  page?: number;
  initialTab?: "shared" | "personal";
};

export function ReaderLayerPanel(props: ReaderLayerPanelProps) {
  return <ReaderLayerPanelContent key={`${props.workspace.scopeKey}:${props.workspace.sessionEpoch ?? ""}:${props.initialTab ?? "shared"}`} {...props} />;
}

function ReaderLayerPanelContent({ workspace, layers: storedLayers, signedIn, page, initialTab = "shared" }: ReaderLayerPanelProps) {
  const t = useMessages("reader");
  const visibilityPrefix = useId();
  const setInputViewport = useInputVisibility("overlay");
  const focusNewName = useCallback((input: HTMLInputElement | null) => {
    setInputViewport(input?.closest<HTMLDivElement>(".reader-layers-backdrop") ?? null);
    input?.focus();
  }, [setInputViewport]);
  const personal = usePersonalLayerManagement(workspace, signedIn);
  const { creating, pending, blocked, deleted, deletedLoaded, feedback } = personal;
  const localExperience = isLocalExperience(workspace);
  const canManage = signedIn && !localExperience;
  const [managingDeleted, setManagingDeleted] = useState(false);
  const [newName, setNewName] = useState("");
  const preferences = useScoreReadingPreferences(workspace, signedIn, storedLayers);
  const layers = preferences.layers
    .map(layer => layer.id === GUEST_NOTE_LAYER_ID ? { ...layer, name: t("previewNotes") } : layer);
  const { shared, personal: own, memberShares } = groupReaderLayers(layers);
  const overrides = shared.filter(layer => layer.scoreSubscriptionOverride !== null || layer.scoreColorOverride != null);

  const saveShared = (changes: PreferenceChange[]) => Promise.all(changes.map(({ layer, ...change }) =>
    preferences.save({ kind: "shared", id: layer.sharedSlot! }, change)));
  const preferenceFeedback = (kind: "shared" | "personal", id: string) => {
    const result = preferences.feedback({ kind, id });
    return result ? <div className="reader-layer-feedback"><p role="status">{result.message}</p>
      {result.retry && <Button onPress={result.retry}>{t("retry")}</Button>}</div> : null;
  };

  const mutationFeedback = (target: string | null, inDeleted = false, showName = false) => {
    if (feedback?.target !== target || feedback.inDeleted !== inDeleted || (!pending && !feedback.message)) return null;
    return <div className="reader-layer-feedback">
      {showName && feedback.name && <strong>{feedback.name}</strong>}
      <p role="status">{pending ? t("processing") : feedback.message}</p>
      {personal.retry && <Button isDisabled={pending} onPress={() => void personal.retry?.()}>{t("retry")}</Button>}
    </div>;
  };
  const missingFeedbackRow = feedback?.target != null && !(feedback.inDeleted ? deleted : own)
    .some(layer => layer.id === feedback.target);

  return (
    <section className="reader-layer-panel" aria-label={t("noteLayers")} aria-busy={pending}>
      <Tabs defaultSelectedKey={initialTab} className="reader-layer-tabs">
        <TabList aria-label={t("layerOptions")}>
          <Tab id="shared">{t("sharedLayer")}</Tab>
          <Tab id="members">{t("memberShares")}</Tab>
          <Tab id="personal">{t("personalLayer")}</Tab>
        </TabList>
        <TabPanel id="shared">
          <div className="reader-layer-tab-bar">
            <p className="reader-layer-help">{t("sharedLayerScoreScope")}</p>
            {shared.length > 0 && <span>{t("visibleLayerCount", { visible: shared.filter(layer => layer.subscribed).length, total: shared.length })}</span>}
          </div>
          {shared.length > 0 ? (
            <div className="layer-card-list">
              {shared.map(layer => (
                <article className="layer-card" key={layer.id}>
                  <div className="layer-card__main reader-layer-row">
                    <label className="layer-row__name" htmlFor={`${visibilityPrefix}-${layer.id}`}><strong>{layer.name}</strong></label>
                    <label className="reader-layer-color" title={t("displayColor")}><span style={{ background: layer.displayColor }} />
                      <input type="color" aria-label={t("namedLayerColor", { name: layer.name })} value={layer.displayColor}
                        onChange={event => void saveShared([{ layer, colorOverride: event.target.value }])} />
                    </label>
                    <label className="layer-row__visibility">
                      <input id={`${visibilityPrefix}-${layer.id}`} aria-label={t("showNamedLayer", { name: layer.name })}
                        checked={layer.subscribed} type="checkbox"
                        onChange={event => void saveShared([{ layer, subscribed: event.target.checked }])} />
                    </label>
                  </div>
                  {preferenceFeedback("shared", layer.sharedSlot!)}
                </article>
              ))}
            </div>
          ) : <p className="reader-layer-help">{t("noReaderSharedLayers")}</p>}
          <div className="reader-layer-preferences">
            {localExperience ? <span>{t("localPreviewDisplay")}</span> : signedIn
              ? <Link to={`/choirs/${workspace.choirId}/preferences`}>{t("driveDisplayDefaults")}</Link>
              : <Link to={loginHref(`/choirs/${workspace.choirId}/scores/${workspace.scoreId}`, { panel: "layers", page })}>{t("signInForDisplayDefaults")}</Link>}
            {shared.length > 0 && <Button className="layer-section__restore" isDisabled={!overrides.length}
              aria-description={t(canManage ? "resetLayerDisplayDescription" : "resetLayerDisplay")}
              onPress={() => void saveShared(overrides.map(layer => ({ layer, subscribed: null, colorOverride: null })))}>
              {t("resetScoreToDriveDefaults")}
            </Button>}
          </div>
        </TabPanel>
        <TabPanel id="members">
          {memberShares.length > 0 ? <>
            <p className="reader-layer-help">{t("memberSharesReadOnly")}</p>
            <div className="layer-card-list">{memberShares.map(layer => <article className="layer-card" key={layer.id}>
              <div className="layer-card__main reader-layer-row">
                <label className="layer-row__name" htmlFor={`${visibilityPrefix}-${layer.id}`}><strong>{layer.name}</strong></label>
                <label className="layer-row__visibility">
                  <input id={`${visibilityPrefix}-${layer.id}`} type="checkbox" aria-label={t("showNamedLayer", { name: layer.name })} checked={layer.subscribed}
                    onChange={event => void preferences.save({ kind: "personal", id: layer.id }, { subscribed: event.target.checked })} />
                </label>
              </div>
              {preferenceFeedback("personal", layer.id)}
            </article>)}</div>
          </> : <p className="reader-layer-help">{t("noReaderMemberShares")}</p>}
        </TabPanel>
        <TabPanel id="personal" className="reader-personal-layers">
          {!canManage && <p className="reader-layer-help">{localExperience ? t("localPreviewLayersHelp") : t("signInToManageLayers")}</p>}
          {mutationFeedback(null)}
          {feedback && (feedback.inDeleted ? !managingDeleted : missingFeedbackRow) && mutationFeedback(feedback.target, feedback.inDeleted, true)}
          {own.length > 0 ? <div className="personal-layer-list">{own.map(layer => <PersonalLayerCard key={layer.id}
            layer={layer} canManage={canManage} localExperience={localExperience} pending={pending} blocked={blocked}
            feedback={mutationFeedback(layer.id)} preferenceFeedback={preferenceFeedback("personal", layer.id)}
            onChange={change => personal.change(layer, change)}
            onSubscribe={subscribed => void preferences.save({ kind: "personal", id: layer.id }, { subscribed })} />)}</div>
            : canManage && !creating && <p className="reader-layer-help">{t("noReaderPersonalLayers")}</p>}
          {canManage && <div className="personal-layer-footer">
            {creating ? <form className="personal-layer-create-form" onSubmit={event => {
              event.preventDefault();
              void personal.create(newName);
            }}>
              <input ref={focusNewName} aria-label={t("newPersonalLayerName")} placeholder={t("examplePersonalLayer")} required maxLength={60} value={newName}
                onChange={event => setNewName(event.target.value)} />
              <div className="settings-actions">
                <Button className="secondary-button" isDisabled={pending} onPress={personal.cancelCreation}>{t("cancel")}</Button>
                <button className="primary-button" disabled={blocked || !newName.trim()}>{t("createPersonalLayer")}</button>
              </div>
            </form> : <Button className="primary-button personal-layer-add" isDisabled={blocked}
              onPress={() => { setNewName(""); personal.startCreation(); }}>
              <Plus size={19} aria-hidden="true" />{t("createPersonalLayer")}
            </Button>}
            <DialogTrigger isOpen={managingDeleted} onOpenChange={open => {
              setManagingDeleted(open);
              if (open) void personal.loadDeleted();
            }}>
              <Button className="personal-layer-recovery" isDisabled={blocked}>
                <RotateCcw size={15} aria-hidden="true" />{t("deletedPersonalLayers")}
              </Button>
              <ModalOverlay className="modal-overlay personal-layer-overlay" isDismissable>
                <Modal className="app-modal personal-layer-sheet">
                  <Dialog className="app-dialog">{({ close }) => <>
                    <div className="dialog-heading">
                      <Heading slot="title">{t("deletedPersonalLayers")}</Heading>
                      <Button className="personal-layer-sheet-close" aria-label={t("close")} onPress={close}>
                        <X size={20} aria-hidden="true" />
                      </Button>
                    </div>
                    {mutationFeedback(null, true)}
                    {feedback?.inDeleted && missingFeedbackRow && mutationFeedback(feedback.target, true, true)}
                    {deletedLoaded && !pending && deleted.length === 0 && <p className="reader-layer-help" role="status">{t("noDeletedPersonalLayers")}</p>}
                    {deleted.map(layer => <div key={layer.id} className="personal-layer-deleted-row">
                      <span>{layer.name}</span>
                      <Button className="personal-layer-restore" aria-label={t("restoreNamedLayer", { name: layer.name })} isDisabled={blocked}
                        onPress={() => void personal.change(layer, { action: "restore" })}>{t("restorePersonalLayer")}</Button>
                      {mutationFeedback(layer.id, true)}
                    </div>)}
                  </>}</Dialog>
                </Modal>
              </ModalOverlay>
            </DialogTrigger>
          </div>}
        </TabPanel>
      </Tabs>
    </section>
  );
}
