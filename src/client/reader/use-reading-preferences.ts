import { getMessages, sourceLocale, useMessages } from "../../i18n";
import type { AnnotationLayerSummary } from "../../shared/annotations";
import { diagnosticFetch } from "../diagnostics/diagnostics";
import { membershipEpoch } from "../platform/membership-epoch";
import { useReadResource } from "../settings/use-read-resource";
import { useReadingPreferenceIntents, currentReadingIntent, setReadingIntent, finishReadingIntent, clearReadingIntent } from "./reading-preference-intents";
import { useEffect, useRef } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { captureLocalWorkspaceSession, type LocalWorkspace } from "../platform/local-workspace";
import { loadDriveReadingPreferences, restoreDriveReadingPreferences, projectDriveReadingPreferences, projectReadingPreferences, flushReadingPreferences, preferenceKey, readReadingPreferences, saveReadingPreference, type PreferenceTarget, type ReadingPreferenceChange } from "./reading-preferences";

const preferenceErrorKeys = [
  "preferenceSignInRequired",
  "preferenceAccessDenied",
  "preferenceCloudSaveFailed",
  "preferenceConnectionFailed",
  "preferenceLockUnavailable",
] as const;

const sourceMessage = getMessages(sourceLocale, "reader");
const preferenceErrorKeyByMessage = new Map(preferenceErrorKeys.map(key => [sourceMessage(key), key]));

function useReadingPreferences(workspace: LocalWorkspace, signedIn: boolean) {
  const t = useMessages("reader");
  const lifetime = useRef<AbortController | null>(null);
  const savedRows = useLiveQuery(() => readReadingPreferences(workspace), [workspace.scopeKey], []);
  const intents = useReadingPreferenceIntents(workspace);
  useEffect(() => {
    for (const intent of intents.filter(row => row.kind === "drive" && row.localState === "saved")) {
      if (savedRows.some(row => row.key === intent.key && row.version === intent.version)) clearReadingIntent(intent.key, intent.version);
    }
  }, [intents, savedRows]);
  const rows = [...savedRows.filter(row => !intents.some(intent => intent.key === row.key)), ...intents];
  useEffect(() => {
    const controller = new AbortController(); lifetime.current = controller;
    if (!signedIn) return () => controller.abort();
    let active = true;
    const retry = () => { void captureLocalWorkspaceSession(workspace).then(current => {
      if (active) return flushReadingPreferences(current, undefined, controller.signal);
    }).catch(() => undefined); };
    retry(); window.addEventListener("online", retry);
    return () => { active = false; controller.abort(); window.removeEventListener("online", retry); };
  }, [workspace, signedIn]);
  const save = async (target: PreferenceTarget, change: ReadingPreferenceChange) => {
    const key = preferenceKey(workspace, target);
    const signal = lifetime.current?.signal;
    const previous = currentReadingIntent(key) ?? savedRows.find(row => row.key === key && !row.observed);
    const intent = { ...previous, ...target, ...change, key, version: crypto.randomUUID(), ownerKey: workspace.ownerKey,
      choirId: workspace.choirId, scoreId: target.kind === "drive" ? "" : workspace.scoreId, pending: true, observed: false, error: null, localState: "saving" as const };
    setReadingIntent(intent);
    try {
      const current = await captureLocalWorkspaceSession(workspace);
      if (currentReadingIntent(key)?.version !== intent.version) return;
      await saveReadingPreference(current, target, { subscribed: intent.subscribed, colorOverride: intent.colorOverride }, intent.version);
      finishReadingIntent(key, intent.version);
      if (signedIn && !signal?.aborted) void flushReadingPreferences(current, undefined, signal, key).catch(() => undefined);
    } catch { finishReadingIntent(key, intent.version, true); }
  };
  const feedback = (target: PreferenceTarget) => {
    const key = preferenceKey(workspace, target);
    const intent = intents.find(row => row.key === key);
    const row = savedRows.find(row => row.key === key);
    if (intent && intent.localState !== "saved") return intent.localState === "failed"
      ? { message: t("preferencesLocalSaveFailed"), retry: () => void save(target, { subscribed: intent.subscribed, colorOverride: intent.colorOverride }) }
      : null;
    const errorKey = row?.error && preferenceErrorKeyByMessage.get(row.error);
    return row?.error ? { message: errorKey ? t(errorKey) : row.error, retry: () => {
      if (signedIn) void captureLocalWorkspaceSession(workspace).then(current => flushReadingPreferences(current, undefined, lifetime.current?.signal, key)).catch(() => undefined);
    } } : null;
  };
  return { rows, save, feedback };
}

export function useScoreReadingPreferences(workspace: LocalWorkspace, signedIn: boolean, layers: AnnotationLayerSummary[]) {
  const { rows, save, feedback } = useReadingPreferences(workspace, signedIn);
  const unobserved = rows.filter(row => !row.observed);
  return { layers: layers.map(layer => projectReadingPreferences(layer, unobserved)), save, feedback };
}

// The page consumes display state and save intent; cache and reconciliation
// knowledge stays with the reading preference implementation.
export function useDriveReadingPreferences(workspace: LocalWorkspace, signedIn: boolean) {
  const resource = useReadResource({ owner: workspace.ownerKey, driveId: workspace.choirId, kind: "reading-defaults" },
    signal => loadDriveReadingPreferences(workspace, signal, async (input, init) => {
      // A shared read can outlive its last subscriber. Reject a pre-removal
      // response before the storage adapter can cache the old defaults.
      const epoch = membershipEpoch(workspace.ownerKey, workspace.choirId);
      const [before, response] = await Promise.all([epoch, diagnosticFetch(input, init)]);
      if (before !== await membershipEpoch(workspace.ownerKey, workspace.choirId)) throw new Error("revoked");
      return response;
    }),
    () => restoreDriveReadingPreferences(workspace));
  const { rows, save, feedback } = useReadingPreferences(workspace, signedIn && resource.authority !== "revoked" && resource.authority !== "signed-out");
  return { drive: resource.data?.drive ?? null, layers: projectDriveReadingPreferences(resource.data?.layers ?? [], rows),
    loading: resource.loading, error: resource.error, authority: resource.authority, refresh: resource.refresh,
    save, feedback };
}
