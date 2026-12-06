import { useMessages } from "../../i18n";
import { RotateCcw } from "lucide-react";
import { useParams, Link } from "react-router-dom";
import { useEffect, useId, useRef, useState } from "react";
import type { DriveLayerPreferenceSummary } from "../../shared/annotations";
import { useApplicationIdentity } from "../auth/application-identity";
import { loginHref } from "../auth/login-return";
import { TaskHeader } from "../components/task-header";
import { settingsError } from "../settings/settings-error";
import { SettingsFeedback } from "../settings/settings-feedback";
import { authenticatedLocalOwnerKey, captureLocalWorkspaceSession, createLocalWorkspace, type LocalWorkspace } from "../platform/local-workspace";
import { useDriveReadingPreferences } from "../reader/use-reading-preferences";
import type { ReadingPreferenceChange } from "../reader/reading-preferences";

export default function DriveLayerPreferencesPage() {
  const { choirId = "" } = useParams();
  const identity = useApplicationIdentity();
  return <DrivePreferenceEntry key={`${identity.localUserId}:${choirId}`} choirId={choirId} userId={identity.localUserId} signedIn={!!identity.authenticatedUserId} restoring={identity.restoring || identity.onlineState === "checking"} />;
}
function DrivePreferenceEntry({ choirId, userId, signedIn, restoring }: { choirId: string; userId: string | null; signedIn: boolean; restoring: boolean }) {
  const t = useMessages("library");
  const [workspace, setWorkspace] = useState<LocalWorkspace | null>(null);
  useEffect(() => {
    let active = true;
    if (userId) void captureLocalWorkspaceSession(createLocalWorkspace(authenticatedLocalOwnerKey(userId), choirId, ""))
      .then(value => { if (active) setWorkspace(value); }).catch(() => undefined);
    return () => { active = false; };
  }, [choirId, userId]);
  if (workspace) return <DriveLayerPreferences workspace={workspace} signedIn={signedIn} />;
  return <div className="app-page"><TaskHeader title={t("readingPreferences")} backTo={`/choirs/${choirId}`} /><main className="page-shell settings-page"><p>{userId || restoring ? t("driveLayerPreferencesRestoringReadingPreferences") : t("driveLayerPreferencesSetDefaultDisplayCloud")}</p>{!userId && !restoring && <Link to={loginHref(`/choirs/${choirId}/preferences`)}>{t("driveLayerPreferencesSetDefaultDisplayAfter")}</Link>}</main></div>;
}
function DriveLayerPreferences({ workspace, signedIn }: { workspace: LocalWorkspace; signedIn: boolean }) {
  const t = useMessages("library");
  const { choirId } = workspace;
  const resource = useDriveReadingPreferences(workspace, signedIn);
  const { layers, save, feedback: preferenceFeedback } = resource;
  return <div className="app-page"><TaskHeader title={t("readingPreferences")} backTo={`/choirs/${choirId}`} />
    <main className="page-shell settings-page settings-ux reading-preferences">
      <header className="settings-heading"><p>{resource.drive?.name}</p><p className="settings-copy">{t("driveLayerPreferencesMusicScoresAppliedCloud")}</p></header>
      <p className="settings-copy">{t("driveLayerPreferencesChangeAutoSave")}</p>
      <SettingsFeedback loading={resource.loading} loadError={resource.error ? settingsError(resource.error, t("updateFailedExistingKept")) : null} message={null} retry={() => void resource.refresh().catch(() => undefined)} />
      {resource.authority === "signed-out" && <Link to={loginHref(`/choirs/${choirId}/preferences`)}>{t("driveLayerPreferencesLogAgain")}</Link>}
      {resource.drive && <section className="settings-card" aria-labelledby="default-note-display">
        <header className="preference-list-heading">
          <h2 id="default-note-display">{t("driveLayerPreferencesNotesDisplayedDefault")}</h2>
          {layers.some(layer => layer.colorOverride) && <span className="preference-reset-hint">
            <RotateCcw size={17} aria-hidden="true" />
            <span>{t("driveLayerPreferencesRestoreDefaultColor2")}</span>
          </span>}
        </header>
        {layers.map(layer => {
          const target = { kind: "drive" as const, id: layer.slot };
          return <DrivePreferenceRow key={layer.slot} layer={layer} feedback={preferenceFeedback(target)}
            onChange={change => void save(target, change)} />;
        })}
      </section>}
    </main>
  </div>;
}

function DrivePreferenceRow({ layer, onChange, feedback }: {
  layer: DriveLayerPreferenceSummary;
  onChange(change: ReadingPreferenceChange): void;
  feedback: { message: string; retry?: () => void } | null;
}) {
  const t = useMessages("library");
  const color = useRef<HTMLInputElement>(null);
  const visibilityId = useId();
  const name = { name: layer.name };
  return <article className="preference-row">
    <div className="preference-row-controls">
      <label className="preference-display-name" htmlFor={visibilityId}>{layer.name}</label>
      <div className="settings-color-control">
        {layer.colorOverride && <button type="button" className="icon-button preference-color-reset"
          aria-label={t("driveLayerPreferencesRestoreDefaultColor", name)}
          title={t("driveLayerPreferencesRestoreDefaultColor2")} onClick={() => {
            color.current?.focus();
            onChange({ colorOverride: null });
          }}><RotateCcw size={17} aria-hidden="true" /></button>}
        <input ref={color} type="color" aria-label={t("driveLayerPreferencesNoteColor2", name)}
          aria-description={t(layer.colorOverride ? "driveLayerPreferencesCustomization" : "driveLayerPreferencesCloudDiskDefault")}
          value={layer.displayColor} onChange={event => onChange({ colorOverride: event.currentTarget.value })} />
      </div>
      <label className="preference-display-toggle">
        <input id={visibilityId} type="checkbox" aria-label={t("driveLayerPreferencesDisplayedDefault", name)}
          checked={layer.subscribed} onChange={event => onChange({ subscribed: event.currentTarget.checked })} />
      </label>
    </div>
    {feedback && <div className="settings-row-feedback">
      <span role="status">{feedback.message}</span>
      {feedback.retry && <button type="button" className="text-button"
        aria-label={t("driveLayerPreferencesTryAgain", name)} onClick={feedback.retry}>{t("retry")}</button>}
    </div>}
  </article>;
}
