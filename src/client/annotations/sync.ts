import { availableAnnotationLayers } from "./guest-notes";
import { toWireOperation } from "./push-request";
import { readingPreferenceVersion } from "../reader/reading-preferences";
import { untilAborted } from "../platform/abortable";
import { diagnoseLocalOperation } from "../diagnostics/local-operation";
import { hasCompleteOfflineLayers } from "../offline/offline-score-verification";
import { parseDiagnosticResponse, diagnosticFetch, recordFailure, diagnosticScope } from "../diagnostics/diagnostics";
import {
  type AnnotationLayerSummary,
  type AnnotationPayload,
  annotationPayloadSchema,
  annotationPullResponseSchema,
  annotationLayerListResponseSchema,
  annotationPushResponseSchema,
} from "../../shared/annotations";
import {
  annotationRecordKey, localDatabase, type LocalAnnotationRecord,
} from "../platform/local-database";
import {
  assertLocalWorkspaceActive,
  captureLocalWorkspaceSession,
  LocalWorkspaceOwnerChangedError,
  type LocalWorkspace,
  withLocalWorkspaceTransaction,
} from "../platform/local-workspace";
import { removeCachedPublications, cacheAnnotationLayers, readAnnotationLayers, applyPulledAnnotations, applyPushResults, prepareAnnotationPush, queueScoreDrafts } from "./annotation-state";

type SyncResult = { pushed: number; pulled: number };
type SyncOptions = { pull: false; signal?: AbortSignal } | {
  pull: true;
  push?: false;
  signal?: AbortSignal;
};
type RefreshTask = {
  workspace: LocalWorkspace;
  controller: AbortController;
  layersStartedAt: number | null;
  callers: number;
  done: Promise<SyncResult>;
};
const refreshTasks = new Map<string, RefreshTask[]>();
let refreshOrder = 0;

// A pull requires a layer refresh started at or after the caller's request.
// A successful result means the entire requested synchronization completed.
export async function syncAnnotations(workspace: LocalWorkspace, options: SyncOptions) {
  const report = diagnosticScope();
  if (!options.pull) {
    return withScoreSyncLock(workspace, async locked => ({
      pushed: await drainAnnotationOutbox(locked, { signal: options.signal }), pulled: 0,
    }), { signal: options.signal });
  }
  const requestedAt = ++refreshOrder;
  options.signal?.throwIfAborted();
  workspace = await diagnoseLocalOperation("sync-lock", () => captureLocalWorkspaceSession(workspace), { report, signal: options.signal });
  options.signal?.throwIfAborted();
  const key = JSON.stringify([workspace.scopeKey, workspace.sessionEpoch, options.push !== false]);
  // Re-entering the same account must neither reuse nor wait for its old
  // in-page refresh. Storage fencing remains authoritative across other tabs.
  for (const tasks of refreshTasks.values()) {
    if (tasks[0]?.workspace.sessionEpoch !== workspace.sessionEpoch && tasks[0]?.workspace.scopeKey === workspace.scopeKey) {
      for (const stale of tasks) stale.controller.abort(new LocalWorkspaceOwnerChangedError());
    }
  }
  const queue = refreshTasks.get(key) ?? [];
  let task = queue.find(entry => !entry.controller.signal.aborted &&
    (entry.layersStartedAt === null || entry.layersStartedAt >= requestedAt));
  if (!task) {
    const controller = new AbortController();
    task = { workspace, controller, layersStartedAt: null, callers: 0, done: Promise.resolve({ pushed: 0, pulled: 0 }) };
    const current = task;
    const previous = queue.at(-1);
    queue.push(current);
    refreshTasks.set(key, queue);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
    current.done = Promise.resolve().then(async () => {
      // Wait outside the storage lock. The cycle below acquires it exactly once.
      if (previous) await untilAborted(previous.done.catch(() => undefined), signal);
      signal.throwIfAborted();
      const result = await withScoreSyncLock(workspace, async locked => {
        current.layersStartedAt = refreshOrder;
        const layers = await refreshLayerCapabilities(locked, signal, report);
        return syncWithLayers(locked, layers, signal, options.push !== false, report);
      }, { signal });
      if (!result) throw new Error("annotation_sync_busy");
      return result;
    });
    const remove = () => {
      const remaining = refreshTasks.get(key)?.filter(entry => entry !== current);
      if (remaining?.length) refreshTasks.set(key, remaining);
      else refreshTasks.delete(key);
    };
    void current.done.then(remove, remove);
  }
  return observeRefresh(task, options.signal);
}

function observeRefresh(task: RefreshTask, signal?: AbortSignal) {
  return new Promise<SyncResult>((resolve, reject) => {
    let finished = false;
    const finish = (error: unknown, result?: SyncResult) => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener("abort", cancelled);
      task.callers--;
      if (task.callers === 0) task.controller.abort();
      if (result) resolve(result);
      else reject(error);
    };
    const cancelled = () => finish(signal?.reason);
    task.callers++;
    signal?.addEventListener("abort", cancelled, { once: true });
    void task.done.then(result => finish(null, result), error => finish(error));
    if (signal?.aborted) cancelled();
  });
}

// /sync, /layers and /annotations share these Worker errors. A generic
// "not_found" can mean the route itself was missing, even on our own Worker.
export async function handleScoreReadFailure(workspace: LocalWorkspace, response: Response, signal: AbortSignal) {
  const { status } = response;
  if (![401, 403, 404, 409].includes(status)) return "service-unavailable";
  const body: unknown = await untilAborted(response.json().catch(() => null), signal);
  await assertLocalWorkspaceActive(workspace);
  signal.throwIfAborted();
  const code = body && typeof body === "object" && "error" in body ? body.error : undefined;
  if (status === 409 && code === "identity_changed") throw new LocalWorkspaceOwnerChangedError();
  if ((status === 401 && code === "authentication_required") || (status === 403 && code === "forbidden") ||
      (status === 404 && code === "score_not_found")) {
    await removeCachedPublications(workspace);
    return status === 404 ? "missing" : "permission-denied";
  }
  return "service-unavailable";
}

async function syncWithLayers(
  workspace: LocalWorkspace,
  layers: AnnotationLayerSummary[],
  signal: AbortSignal,
  push: boolean,
  report: ReturnType<typeof diagnosticScope>,
): Promise<SyncResult> {
  const diagnostics = { report, signal };
  const base = `/api/choirs/${encodeURIComponent(workspace.choirId)}/scores/${encodeURIComponent(workspace.scoreId)}`;

  // A rejected push still allows readable cloud changes to reach this device.
  let pushed = 0;
  let pushError: unknown;
  try { if (push) pushed = await diagnoseLocalOperation("sync-push", () => drainAnnotationOutbox(workspace, { signal, layers }), diagnostics); }
  catch (error) { pushError = error; }
  signal.throwIfAborted();
  await assertLocalWorkspaceActive(workspace);
  const checkpoint = await diagnoseLocalOperation("sync-pull", () => localDatabase.annotationSyncCursors.get(workspace.scopeKey), diagnostics);
  const layerIds = layers.map(layer => layer.id).sort();
  let cursor = JSON.stringify(checkpoint?.layerIds) === JSON.stringify(layerIds) ? checkpoint?.cursor ?? 0 : 0;
  let pulled = 0;
  while (true) {
    const response = await diagnoseLocalOperation("sync-pull", () => refreshRequest(`${base}/annotations?cursor=${cursor}${workspace.ownerKey.startsWith("experience:") ? "&experience=1" : ""}`, signal), diagnostics);
    await assertLocalWorkspaceActive(workspace);
    signal.throwIfAborted();
    if (!response.ok) {
      await handleScoreReadFailure(workspace, response, signal);
      throw new Error("annotation_pull_failed");
    }
    const body = await parseDiagnosticResponse(response, annotationPullResponseSchema);
    signal.throwIfAborted();
    await diagnoseLocalOperation("sync-apply", () => applyPulledAnnotations(workspace, body.cursor, body.objects, layerIds), diagnostics);
    pulled += body.objects.length;
    if (!body.hasMore || body.cursor <= cursor) break;
    cursor = body.cursor;
  }
  if (pushError) throw pushError;
  return { pushed, pulled };
}

export async function refreshLayerCapabilities(workspace: LocalWorkspace, signal: AbortSignal, report = diagnosticScope()) {
  const preferenceVersion = await readingPreferenceVersion(workspace);
  const diagnostics = { report, signal };
  await assertLocalWorkspaceActive(workspace);
  signal.throwIfAborted();
  const base = `/api/choirs/${encodeURIComponent(workspace.choirId)}/scores/${encodeURIComponent(workspace.scoreId)}`;
  const layerResponse = await diagnoseLocalOperation("sync-layers-request", async () => {
    const response = await refreshRequest(`${base}/layers${workspace.ownerKey.startsWith("experience:") ? "?experience=1" : ""}`, signal);
    await assertLocalWorkspaceActive(workspace);
    signal.throwIfAborted();
    if (!response.ok) {
      const state = await handleScoreReadFailure(workspace, response, signal);
      throw new Error(state === "service-unavailable" ? "annotation_layers_unavailable" : "annotation_layer_access_denied");
    }
    return response;
  }, diagnostics);
  const { layers, sharedLayerRevision } = await diagnoseLocalOperation("sync-layers-response", () => parseDiagnosticResponse(layerResponse, annotationLayerListResponseSchema), diagnostics);
  return applyLayerCapabilities(workspace, { layers, sharedLayerRevision }, preferenceVersion, signal, report);
}

export async function applyLayerCapabilities(workspace: LocalWorkspace,
  { layers, sharedLayerRevision, scoreVersionId }: { layers: AnnotationLayerSummary[]; sharedLayerRevision: number; scoreVersionId?: string },
  preferenceVersion: Awaited<ReturnType<typeof readingPreferenceVersion>>, signal: AbortSignal, report = diagnosticScope()) {
  const diagnostics = { report, signal };
  await assertLocalWorkspaceActive(workspace);
  signal.throwIfAborted();
  await diagnoseLocalOperation("sync-layers-identity", async () => {
    if (!hasCompleteOfflineLayers(layers, workspace.ownerKey)) {
      await removeCachedPublications(workspace);
      throw new Error("annotation_layer_identity_mismatch");
    }
  }, diagnostics);
  const previous = await diagnoseLocalOperation("sync-layers-cache", () => readAnnotationLayers(workspace), diagnostics);
  const applied = workspace.ownerKey.startsWith("user:") ? layers : layers.map(layer => ({
    ...layer,
    ...(() => {
      const saved = previous.find(entry => entry.id === layer.id);
      return saved ? { subscribed: saved.subscribed, scoreSubscriptionOverride: saved.scoreSubscriptionOverride,
        scoreColorOverride: saved.scoreColorOverride, displayColor: saved.scoreColorOverride ?? layer.displayColor,
        colorSource: saved.scoreColorOverride ? "score" as const : layer.colorSource } : {};
    })(),
  }));
  signal.throwIfAborted();
  await diagnoseLocalOperation("sync-layers-cache", async () => {
    if (!await cacheAnnotationLayers(workspace, applied, sharedLayerRevision, preferenceVersion, scoreVersionId)) throw new Error("shared_layer_state_changed");
  }, diagnostics);
  await assertLocalWorkspaceActive(workspace);
  signal.throwIfAborted();
  return availableAnnotationLayers(workspace, applied);

}

function refreshRequest(url: string, signal: AbortSignal) {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  return untilAborted(diagnosticFetch(url, { signal: requestSignal }), requestSignal);
}

export class AnnotationPushError extends Error {
  constructor(readonly responseStatus: number) {
    super("annotation_push_failed");
  }
}

export async function pushPendingAnnotations(
  workspace: LocalWorkspace,
  options: { maxOperations: number },
) {
  await assertLocalWorkspaceActive(workspace);
  return withScoreSyncLock(workspace, (workspace) =>
    drainAnnotationOutbox(workspace, options),
    { ifAvailable: true },
  );
}

// A move needs a confirmed canonical version. Keep ordinary offline drafts in
// their original layer until the server atomically accepts the new ownership.
export async function moveAnnotation(workspace: LocalWorkspace, target: { id: string; layerId: string; payload: AnnotationPayload }, layerId: string, signal: AbortSignal) {
  if (!workspace.ownerKey.startsWith("user:") || !navigator.onLine) throw new Error("annotation_move_requires_connection");
  return withScoreSyncLock(workspace, async locked => {
    await queueScoreDrafts(locked);
    const refresh = async (push: boolean) => {
      const report = diagnosticScope();
      const layers = await refreshLayerCapabilities(locked, signal, report);
      await syncWithLayers(locked, layers, signal, push, report);
      return layers;
    };
    const layers = await refresh(true);
    const key = annotationRecordKey(locked.scopeKey, target.id);
    const matches = (note: LocalAnnotationRecord | undefined) => note && !note.deleted && note.state === "synced"
      && JSON.stringify(annotationPayloadSchema.parse(note.payload)) === JSON.stringify(annotationPayloadSchema.parse(target.payload));
    const note = await localDatabase.annotations.get(key);
    // A previous response may have been lost. Refresh settles it before retry.
    if (matches(note) && note!.layerId === layerId) return note!;
    if (!matches(note) || note!.layerId !== target.layerId || layerId === target.layerId
      || ![target.layerId, layerId].every(id => layers.some(layer => layer.id === id && layer.canEdit))) throw new Error("annotation_move_unavailable");
    const operation = { opId: crypto.randomUUID(), annotationId: target.id, sourceLayerId: target.layerId,
      layerId, baseVersion: note!.version, type: "upsert", payload: note!.payload };
    try {
      const response = await diagnosticFetch(`/api/choirs/${locked.choirId}/scores/${locked.scoreId}/annotations/move`, {
        method: "POST", signal, headers: { "content-type": "application/json", "x-same-page-owner-user-id": locked.ownerKey.slice(5) },
        body: JSON.stringify({ operations: [operation] }),
      });
      if (!response.ok) throw new Error("annotation_move_failed");
      const { results } = await parseDiagnosticResponse(response, annotationPushResponseSchema);
      const result = results.length === 1 && results[0].opId === operation.opId ? results[0] : null;
      if (result?.status !== "accepted" || result.object?.id !== operation.annotationId) throw new Error("annotation_move_not_accepted");
      const checkpoint = await localDatabase.annotationSyncCursors.get(locked.scopeKey);
      await applyPulledAnnotations(locked, checkpoint?.cursor ?? 0, [result.object], checkpoint?.layerIds);
      return result.object;
    } catch (error) {
      // No second write on an uncertain response: read back the same object.
      await refresh(false).catch(() => undefined);
      const current = await localDatabase.annotations.get(key);
      if (matches(current) && current!.layerId === layerId) return current!;
      throw error;
    }
  }, { signal });
}

async function drainAnnotationOutbox(
  workspace: LocalWorkspace,
  options: { maxOperations?: number; signal?: AbortSignal; layers?: AnnotationLayerSummary[] } = {},
) {
  await assertLocalWorkspaceActive(workspace);
  if (!workspace.ownerKey.startsWith("user:")) return 0;
  const layers = options.layers ?? await refreshLayerCapabilities(workspace,
    options.signal ?? AbortSignal.timeout(30_000));
  const editableLayerIds = new Set(layers.filter(layer => layer.canEdit).map(layer => layer.id));
  let pushed = 0;
  const maxOperations = options.maxOperations ?? Number.POSITIVE_INFINITY;
  while (pushed < maxOperations) {
    const batch = await prepareAnnotationPush(workspace, maxOperations - pushed, editableLayerIds);
    if (batch.length === 0) return pushed;
    await assertLocalWorkspaceActive(workspace);
    options.signal?.throwIfAborted();
    const expectedUserId = authenticatedUserId(workspace);
    if (!expectedUserId) throw new Error("annotation_push_requires_user_owner");
    const signal = AbortSignal.any([AbortSignal.timeout(30_000), ...(options.signal ? [options.signal] : [])]);
    const response = await untilAborted(diagnosticFetch(
      `/api/choirs/${workspace.choirId}/scores/${workspace.scoreId}/annotations/push`,
      {
        method: "POST",
        signal,
        headers: {
          "content-type": "application/json",
          "x-same-page-owner-user-id": expectedUserId,
        },
        body: JSON.stringify({ operations: batch.map(toWireOperation) }),
      },
    ), signal);
    options.signal?.throwIfAborted();
    if (!response.ok) throw new AnnotationPushError(response.status);
    const body = await parseDiagnosticResponse(response, annotationPushResponseSchema);
    await assertLocalWorkspaceActive(workspace);
    const submitted = new Map(batch.map(op => [op.opId, op.annotationId]));
    if (body.results.length !== batch.length ||
        new Set(body.results.map(result => result.opId)).size !== batch.length ||
        body.results.some(result => !submitted.has(result.opId))) {
      throw new Error("annotation_push_incomplete_response");
    }
    // A replay can return a newer version or hide a now-private note, never substitute another ID.
    const verified = body.results.filter(result => !result.object || result.object.id === submitted.get(result.opId));
    if (verified.some((result) => result.status === "conflict")) {
      recordFailure({ operation: "sync", category: "conflict", stage: "push" });
    }
    if (verified.some((result) => result.status === "op_id_reused")) {
      recordFailure({ operation: "sync", category: "validation", stage: "push" });
    }
    options.signal?.throwIfAborted();
    // Commit valid siblings before stopping the drain. Retry only outstanding operations next time.
    await applyPushResults(workspace, batch, verified);
    if (verified.length !== batch.length) throw new Error("annotation_push_incomplete_response");
    pushed += batch.length;
  }
  return pushed;
}

function authenticatedUserId(workspace: LocalWorkspace) {
  return workspace.ownerKey.startsWith("user:")
    ? workspace.ownerKey.slice("user:".length)
    : null;
}

export async function withScoreSyncLock<T>(
  workspace: LocalWorkspace,
  action: (workspace: LocalWorkspace) => Promise<T>,
  options: { ifAvailable?: boolean; signal?: AbortSignal } = {},
) {
  workspace = await diagnoseLocalOperation("sync-lock", () => captureLocalWorkspaceSession(workspace), { signal: options.signal });
  options.signal?.throwIfAborted();
  const scopeKey = workspace.scopeKey;
  if (navigator.locks) {
    return navigator.locks.request(`same-page:sync:${scopeKey}`, options, async (lock) => {
      if (!lock) return undefined;
      await assertLocalWorkspaceActive(workspace);
      return observeSync(workspace, () => action(workspace));
    });
  }
  const owner = crypto.randomUUID();
  while (true) {
    options.signal?.throwIfAborted();
    const acquired = await withLocalWorkspaceTransaction(
      workspace,
      "rw",
      [localDatabase.syncLeases],
      async () => {
        const current = await localDatabase.syncLeases.get(scopeKey);
        if (current && current.expiresAt > Date.now() &&
            (current.sessionEpoch === undefined || current.sessionEpoch === workspace.sessionEpoch)) return false;
        await localDatabase.system.put({ key: `annotation-sync-fence:${scopeKey}`, value: owner });
        await localDatabase.syncLeases.put({
          ...workspace, lockOwner: owner, expiresAt: Date.now() + 120_000,
        });
        return true;
      },
    );
    if (acquired) break;
    if (!options.signal || options.ifAvailable) return undefined;
    await untilAborted(new Promise<void>(resolve => setTimeout(resolve, 50)), options.signal);
  }
  try {
    return await observeSync(workspace, () => action({ ...workspace, syncLockToken: owner }));
  } finally {
    // Releasing our own lease needs no active identity. An expired session
    // must not strand the next session, nor delete a successor's lease.
    await localDatabase.transaction("rw", localDatabase.syncLeases, async () => {
      const current = await localDatabase.syncLeases.get(scopeKey);
      if (current?.lockOwner === owner) await localDatabase.syncLeases.delete(scopeKey);
    });
  }
}

// Observe the existing sync lock, including background recovery, without
// treating request completion as proof that every local object was accepted.
const syncActivity = new Map<string, { sessionEpoch: string | undefined; state: "running" | "failed" }>();
const syncListeners = new Set<() => void>();
const syncActivityOwners = new Map<string, symbol>();
export const subscribeAnnotationSync = (listener: () => void) => {
  syncListeners.add(listener);
  return () => { syncListeners.delete(listener); };
};
export const getAnnotationSyncActivity = (scopeKey: string, sessionEpoch?: string) => {
  const activity = syncActivity.get(scopeKey);
  return activity && (sessionEpoch === undefined || activity.sessionEpoch === sessionEpoch) ? activity.state : "idle";
};
async function observeSync<T>(workspace: LocalWorkspace, action: () => Promise<T>) {
  const owner = Symbol();
  syncActivityOwners.set(workspace.scopeKey, owner);
  const publish = (state: "running" | "failed" | "idle") => {
    if (syncActivityOwners.get(workspace.scopeKey) !== owner) return;
    if (state === "idle") { syncActivity.delete(workspace.scopeKey); syncActivityOwners.delete(workspace.scopeKey); }
    else syncActivity.set(workspace.scopeKey, { sessionEpoch: workspace.sessionEpoch, state });
    syncListeners.forEach(listener => listener());
  };
  publish("running");
  try {
    const result = await action();
    publish("idle");
    return result;
  } catch (error) {
    publish(error instanceof LocalWorkspaceOwnerChangedError ||
      (error instanceof DOMException && error.name === "AbortError") ? "idle" : "failed");
    throw error;
  }
}
