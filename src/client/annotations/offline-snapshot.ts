import { untilAborted } from "../platform/abortable";
import { isAssetBootstrap } from "../updates/worker-request";
import {
  annotationLayerSummarySchema,
  annotationPayloadSchema,
} from "../../shared/annotations";
import {
  localDatabase,
  type OfflineAnnotationSnapshot,
} from "../platform/local-database";
import {
  assertLocalWorkspaceActive,
  type LocalWorkspace,
  withLocalWorkspaceTransaction,
} from "../platform/local-workspace";

export async function captureOfflineAnnotationSnapshot(
  workspace: LocalWorkspace,
): Promise<OfflineAnnotationSnapshot> {
  await assertLocalWorkspaceActive(workspace);
  return withLocalWorkspaceTransaction(
    workspace,
    "r",
    [
      localDatabase.annotationLayers,
      localDatabase.annotations,
      localDatabase.annotationSyncCursors,
    ],
    async () => {
      const layers = await localDatabase.annotationLayers
        .where("scopeKey")
        .equals(workspace.scopeKey)
        .toArray();
      const layerIds = new Set(layers.map(layer => layer.id));
      const annotations = await localDatabase.annotations
        .where("scopeKey")
        .equals(workspace.scopeKey)
        .filter(annotation => layerIds.has(annotation.layerId))
        .toArray();
      for (const layer of layers) annotationLayerSummarySchema.parse(layer);
      for (const annotation of annotations) {
        if (annotation.payload) annotationPayloadSchema.parse(annotation.payload);
      }
      return {
        layers,
        annotations,
        cursor:
          (await localDatabase.annotationSyncCursors.get(workspace.scopeKey))
            ?.cursor ?? 0,
        verifiedAt: Date.now(),
      };
    },
  );
}

export async function ensureOfflineAppShell(signal?: AbortSignal) {
  if (!("serviceWorker" in navigator)) {
    throw new Error("service_worker_unavailable");
  }
  const workers = navigator.serviceWorker;
  let registration = await workers.getRegistration();
  // The reader can display a PDF before first install. Only background
  // preparation waits, within its existing cancellation and timeout budget.
  if (signal && !registration?.active && workers.ready) {
    registration = await untilAborted(workers.ready, signal);
  }
  if (!registration) throw new Error("service_worker_not_registered");
  // ready can resolve to the temporary asset router. Wait for the real
  // installer, never force an update or require this tab to be controlled.
  if (signal && isAssetBootstrap(registration.active)) {
    await waitForFullShell(registration, signal);
  }
  if (!registration.active || isAssetBootstrap(registration.active)) throw new Error("service_worker_not_active");
}

async function waitForFullShell(registration: ServiceWorkerRegistration, signal: AbortSignal) {
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  try {
    await untilAborted(new Promise<void>(resolve => {
      const observe = () => {
        const worker = registration.installing ?? registration.waiting ?? registration.active;
        if (!worker || isAssetBootstrap(worker)) return;
        const changed = () => {
          if (worker.state === "activated" || worker.state === "redundant") resolve();
        };
        worker.addEventListener("statechange", changed, options);
        changed();
      };
      registration.addEventListener("updatefound", observe, options);
      observe();
    }), signal);
  } finally { listeners.abort(); }
}
