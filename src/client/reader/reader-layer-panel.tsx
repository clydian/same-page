import { Ellipsis } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button, Tab, TabList, TabPanel, Tabs } from "react-aria-components";
import { Link } from "react-router-dom";
import { useMessages } from "../../i18n";
import type { AnnotationLayerSummary } from "../../shared/annotations";
import { GUEST_NOTE_LAYER_ID, isLocalExperience } from "../annotations/guest-notes";
import { loginHref } from "../auth/login-return";
import type { LocalWorkspace } from "../platform/local-workspace";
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
  const actionsId = useId();
  const personalTools = useRef<HTMLButtonElement>(null);
  const newNameInput = useRef<HTMLInputElement>(null);
  const deletedSection = useRef<HTMLElement>(null);
  const restoreToolsFocus = useRef(false);
  const personal = usePersonalLayerManagement(workspace, signedIn);
  const { creating, pending, blocked, deleted, deletedLoaded, feedback } = personal;
  const localExperience = isLocalExperience(workspace);
  const canManage = signedIn && !localExperience;
  const [toolsOpen, setToolsOpen] = useState(false);
  const [managingDeleted, setManagingDeleted] = useState(false);
  const [newName, setNewName] = useState("");
  const preferences = useScoreReadingPreferences(workspace, signedIn, storedLayers);
  const layers = preferences.layers
    .map(layer => layer.id === GUEST_NOTE_LAYER_ID ? { ...layer, name: t("previewNotes") } : layer);
  const { shared, personal: own, memberShares } = groupReaderLayers(layers);
  const overrides = shared.filter(layer => layer.scoreSubscriptionOverride !== null || layer.scoreColorOverride != null);

  useLayoutEffect(() => {
    if (creating) newNameInput.current?.focus();
  }, [creating]);

  useLayoutEffect(() => {
    if (managingDeleted) deletedSection.current?.focus();
  }, [managingDeleted]);

  useLayoutEffect(() => {
    if (!managingDeleted && !blocked && restoreToolsFocus.current) {
      restoreToolsFocus.current = false;
      personalTools.current?.focus({ preventScroll: true });
    }
  }, [blocked, managingDeleted]);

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
          {shared.length > 0 ? <>
            <div className="reader-layer-tab-bar">
              <span>{t("visibleLayerCount", { visible: shared.filter(layer => layer.subscribed).length, total: shared.length })}</span>
              {overrides.length > 0 && <Button className="layer-section__restore"
                aria-description={t("resetLayerDisplayDescription")}
                onPress={() => void saveShared(overrides.map(layer => ({ layer, subscribed: null, colorOverride: null })))}>
                {t("resetLayerDisplay")}
              </Button>}
            </div>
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
          </> : <p className="reader-layer-help">{t("noReaderSharedLayers")}</p>}
          <div className="reader-layer-preferences">
            {localExperience ? <span>{t("localPreviewDisplay")}</span> : signedIn
              ? <Link to={`/choirs/${workspace.choirId}/preferences`}>{t("driveDisplayDefaults")}</Link>
              : <Link to={loginHref(`/choirs/${workspace.choirId}/scores/${workspace.scoreId}`, { panel: "layers", page })}>{t("signInForDisplayDefaults")}</Link>}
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
        <TabPanel id="personal">
          {canManage ? <>
            <div className="reader-layer-tab-bar reader-layer-tab-bar--personal">
              <Button ref={personalTools} className="personal-layer-tools" aria-label={t("personalLayerTools")}
                aria-expanded={toolsOpen} aria-controls={actionsId} isDisabled={blocked} onPress={() => setToolsOpen(open => !open)}>
                <Ellipsis size={18} aria-hidden="true" />{t("tools")}
              </Button>
            </div>
            <div id={actionsId} hidden={!toolsOpen} className="personal-layer-actions personal-layer-actions--section">
              <Button isDisabled={blocked || creating} onPress={() => { setToolsOpen(false); setNewName(""); personal.startCreation(); }}>
                {t("createPersonalLayer")}
              </Button>
              <Button isDisabled={blocked || managingDeleted} onPress={() => { setToolsOpen(false); setManagingDeleted(true); void personal.loadDeleted(); }}>
                {t("deletedPersonalLayers")}
              </Button>
            </div>
          </> : <p className="reader-layer-help">{localExperience ? t("localPreviewLayersHelp") : t("signInToManageLayers")}</p>}
          {mutationFeedback(null)}
          {feedback && (feedback.inDeleted ? !managingDeleted : missingFeedbackRow) && mutationFeedback(feedback.target, feedback.inDeleted, true)}
          {canManage && creating && <form className="personal-layer-create-form" onSubmit={event => { event.preventDefault(); void personal.create(newName); }}>
            <input ref={newNameInput} aria-label={t("newPersonalLayerName")} placeholder={t("examplePersonalLayer")} required maxLength={60} value={newName}
              onChange={event => setNewName(event.target.value)} />
            <button disabled={blocked || !newName.trim()}>{t("createPersonalLayer")}</button>
            <Button isDisabled={pending} onPress={personal.cancelCreation}>{t("cancel")}</Button>
          </form>}
          {own.length > 0 ? <div className="personal-layer-list">{own.map(layer => <PersonalLayerCard key={layer.id}
            layer={layer} canManage={canManage} localExperience={localExperience} pending={pending} blocked={blocked}
            feedback={mutationFeedback(layer.id)} preferenceFeedback={preferenceFeedback("personal", layer.id)}
            onChange={change => personal.change(layer, change)}
            onSubscribe={subscribed => void preferences.save({ kind: "personal", id: layer.id }, { subscribed })} />)}</div>
            : canManage && !creating && <p className="reader-layer-help">{t("noReaderPersonalLayers")}</p>}
          {canManage && managingDeleted && <section className="personal-layer-management" ref={deletedSection} tabIndex={-1} aria-label={t("deletedPersonalLayers")}>
            <div className="layer-section__heading">
              <h3>{t("deletedPersonalLayers")}</h3>
              <Button onPress={() => { restoreToolsFocus.current = true; setManagingDeleted(false); }}>{t("close")}</Button>
            </div>
            {mutationFeedback(null, true)}
            {feedback?.inDeleted && missingFeedbackRow && mutationFeedback(feedback.target, true, true)}
            {pending && <p role="status">{t("updatingPersonalLayers")}</p>}
            {deletedLoaded && !pending && deleted.length === 0 && <p className="reader-layer-help" role="status">{t("noDeletedPersonalLayers")}</p>}
            {deleted.map(layer => <div key={layer.id} className="personal-layer-deleted-row">
              <span>{layer.name}</span>
              <Button isDisabled={blocked} onPress={() => void personal.change(layer, { action: "restore" })}>{t("restoreNamedLayer", { name: layer.name })}</Button>
              {mutationFeedback(layer.id, true)}
            </div>)}
          </section>}
        </TabPanel>
      </Tabs>
    </section>
  );
}
