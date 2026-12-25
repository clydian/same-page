import { annotationPullResponseSchema, annotationPushResponseSchema, type AnnotationLayerSummary, type AnnotationObjectRecord } from "../../shared/annotations";
import { fromCanonical, newPrivateCopyOp, privateCopyId } from "../annotations/annotation-state";
import { refreshLayerCapabilities, withScoreSyncLock } from "../annotations/sync";
import { diagnosticFetch, parseDiagnosticResponse } from "../diagnostics/diagnostics";
import { hasValidSnapshotShape } from "../offline/offline-score-verification";
import { localDatabase as db, type LocalAnnotationRecord } from "../platform/local-database";
import { assertLocalWorkspaceActive, withLocalWorkspaceTransaction, type LocalWorkspace } from "../platform/local-workspace";

export function pausedNotes(notes: LocalAnnotationRecord[], layers: AnnotationLayerSummary[]) {
  const editable = new Set(layers.filter(layer => layer.canEdit).map(layer => layer.id));
  return notes.filter(note => note.state !== "synced" && note.state !== "conflict" &&
    (note.syncErrorCode === "permission_denied" || !editable.has(note.layerId)));
}

export function privateTarget(layer: AnnotationLayerSummary) {
  return layer.kind === "personal" && layer.canEdit && layer.sharing === false && !layer.deletedAt;
}

// The incremental cursor may have passed a cloud edit while the local draft
// masked it. Read without pushing or advancing the normal sync checkpoint.
async function cloudOriginals(workspace: LocalWorkspace, ids: Set<string>, signal: AbortSignal) {
  const originals = new Map<string, AnnotationObjectRecord>();
  const base = `/api/choirs/${encodeURIComponent(workspace.choirId)}/scores/${encodeURIComponent(workspace.scoreId)}`;
  let cursor = 0;
  while (ids.size) {
    const response = await diagnosticFetch(`${base}/annotations?cursor=${cursor}`, { signal });
    if (!response.ok) throw new Error("annotation_pull_failed");
    const page = await parseDiagnosticResponse(response, annotationPullResponseSchema);
    await assertLocalWorkspaceActive(workspace);
    for (const object of page.objects) if (ids.has(object.id)) originals.set(object.id, object);
    if (!page.hasMore) break;
    if (page.cursor <= cursor) throw new Error("annotation_cursor_stalled");
    cursor = page.cursor;
  }
  return originals;
}

// Persist the intent on the source draft, never as an ordinary editable copy.
// A lost response, restart or changed destination must reuse the same object ID.
async function copyPrivately(workspace: LocalWorkspace, notes: LocalAnnotationRecord[], target: string,
  layers: AnnotationLayerSummary[], cloud: Map<string, AnnotationObjectRecord>, signal: AbortSignal) {
  const pending = notes.filter(note => !cloud.has(privateCopyId(note)!));
  for (let offset = 0; offset < pending.length; offset += 100) {
    const operations = pending.slice(offset, offset + 100).map(note => {
      const layer = layers.find(item => item.id === note.layerId);
      return {
        opId: privateCopyId(note), annotationId: privateCopyId(note), layerId: target, baseVersion: 0, type: "upsert",
        payload: layer?.kind === "shared" ? { ...note.payload, color: layer.displayColor } : note.payload,
      };
    });
    await assertLocalWorkspaceActive(workspace);
    const response = await diagnosticFetch(`/api/choirs/${workspace.choirId}/scores/${workspace.scoreId}/annotations/private-copy`, {
      method: "POST", signal, headers: { "content-type": "application/json", "x-same-page-owner-user-id": workspace.ownerKey.slice(5) },
      body: JSON.stringify({ operations }),
    });
    if (!response.ok) throw new Error("private_copy_failed");
    const { results } = await parseDiagnosticResponse(response, annotationPushResponseSchema);
    if (results.some(result => result.status === "permission_denied")) {
      await refreshLayerCapabilities(workspace, signal);
      throw new Error("private_layer_unavailable");
    }
    for (const op of operations) {
      const result = results.find(item => item.opId === op.opId);
      if (result?.status !== "accepted" || !result.object || result.object.id !== op.annotationId ||
        result.object.layerId !== target) throw new Error("private_copy_unconfirmed");
      cloud.set(result.object.id, result.object);
    }
  }
}

export async function resolvePausedNotes(workspace: LocalWorkspace, reviewed: LocalAnnotationRecord[],
  targetId: string | null, signal: AbortSignal) {
  if (!workspace.ownerKey.startsWith("user:") || !reviewed.length) throw new Error("invalid_note_resolution");
  const resolved = await withScoreSyncLock(workspace, async locked => {
    const layers = await refreshLayerCapabilities(locked, signal);
    const ids = new Set(reviewed.map(note => note.id));
    const lookup = new Set(ids);
    for (const note of reviewed) {
      const id = privateCopyId(note);
      if (id) lookup.add(id);
    }
    const cloud = await cloudOriginals(locked, lookup, signal);

    const transact = (notes: LocalAnnotationRecord[], stage: boolean) => withLocalWorkspaceTransaction(locked, "rw",
      [db.annotations, db.annotationLayers, db.annotationOutbox, db.offlineSnapshots], async () => {
        signal.throwIfAborted();
        const current = await db.annotationLayers.where("scopeKey").equals(locked.scopeKey).toArray();
        if (stage && !current.some(layer => layer.id === targetId && privateTarget(layer))) throw new Error("private_layer_unavailable");
        const staged: LocalAnnotationRecord[] = [];
        for (const note of notes) {
          const live = await db.annotations.get(note.key);
          if (note.scopeKey !== locked.scopeKey || !live || JSON.stringify(live) !== JSON.stringify(note) ||
            (!privateCopyId(note) && current.some(layer => layer.id === note.layerId && layer.canEdit))) throw new Error("paused_note_changed");
          const original = cloud.get(note.id);
          if (layers.some(layer => layer.id === note.layerId) && note.version > 0 &&
            (!original || original.version < note.version)) throw new Error("missing_original");

          await db.annotationOutbox.where("[scopeKey+annotationId]").equals([locked.scopeKey, note.id]).delete();
          if (stage) {
            if (!note.payload || note.deleted) throw new Error("missing_note_payload");
            const draft: LocalAnnotationRecord = { ...live, lastOpId: privateCopyId(live) ? live.lastOpId : newPrivateCopyOp(),
              state: "sync-error", syncErrorCode: "permission_denied" };
            await db.annotations.put(draft);
            staged.push(draft);
            continue;
          }
          if (targetId) {
            const copy = cloud.get(privateCopyId(note)!);
            if (!copy || copy.deleted) throw new Error("private_copy_unconfirmed");
            const canonical = fromCanonical(locked, copy);
            const local = await db.annotations.get(canonical.key);
            if (!local || (local.state === "synced" && local.version < copy.version)) await db.annotations.put(canonical);
          }
          if (original) await db.annotations.put(fromCanonical(locked, original));
          else await db.annotations.delete(note.key);
        }
        await db.offlineSnapshots.where("scopeKey").equals(locked.scopeKey).filter(hasValidSnapshotShape).modify(record => {
          record.annotationSnapshot.annotations = record.annotationSnapshot.annotations.filter(note => !ids.has(note.id));
        });
        signal.throwIfAborted();
        return staged;
      });
    if (targetId) {
      const staged = await transact(reviewed, true);
      await copyPrivately(locked, staged, targetId, layers, cloud, signal);
      await transact(staged, false);
    } else await transact(reviewed, false);
    return true;
  }, { signal });
  if (!resolved) throw new Error("reader_sync_busy");
}
