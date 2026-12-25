import { annotationPullResponseSchema, type AnnotationLayerSummary, type AnnotationObjectRecord } from "../../shared/annotations";
import { fromCanonical, queueScoreDrafts, saveAnnotationDraft } from "../annotations/annotation-state";
import { requestOutboxRecovery } from "../annotations/outbox-recovery";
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

export async function resolvePausedNotes(workspace: LocalWorkspace, reviewed: LocalAnnotationRecord[],
  targetId: string | null, signal: AbortSignal) {
  if (!workspace.ownerKey.startsWith("user:") || !reviewed.length) throw new Error("invalid_note_resolution");
  const resolved = await withScoreSyncLock(workspace, async locked => {
    const layers = await refreshLayerCapabilities(locked, signal);
    const ids = new Set(reviewed.map(note => note.id));
    const originals = await cloudOriginals(locked, ids, signal);
    signal.throwIfAborted();

    return withLocalWorkspaceTransaction(locked, "rw", [db.annotations, db.annotationLayers, db.annotationOutbox,
      db.annotationConflicts, db.offlineSnapshots], async () => {
      const current = await db.annotationLayers.where("scopeKey").equals(locked.scopeKey).toArray();
      if (targetId && !current.some(layer => layer.id === targetId && privateTarget(layer))) throw new Error("private_layer_unavailable");
      const copies = new Set<string>();
      for (const note of reviewed) {
        const live = await db.annotations.get(note.key);
        if (note.scopeKey !== locked.scopeKey || !live || JSON.stringify(live) !== JSON.stringify(note) ||
          current.some(layer => layer.id === note.layerId && layer.canEdit)) throw new Error("paused_note_changed");
        const original = originals.get(note.id);
        const layer = layers.find(item => item.id === note.layerId);
        if (layer && note.version > 0 && (!original || original.version < note.version)) throw new Error("missing_original");

        if (targetId) {
          if (!note.payload || note.deleted) throw new Error("missing_note_payload");
          const id = crypto.randomUUID();
          const payload = layer?.kind === "shared" ? { ...note.payload, color: layer.displayColor } : note.payload;
          await saveAnnotationDraft(locked, { id, layerId: targetId, payload });
          copies.add(id);
        }
        await db.annotationOutbox.where("[scopeKey+annotationId]").equals([locked.scopeKey, note.id]).delete();
        if (original) await db.annotations.put(fromCanonical(locked, original));
        else await db.annotations.delete(note.key);
      }
      // An offline snapshot must never resurrect discarded drafts on reopen.
      await db.offlineSnapshots.where("scopeKey").equals(locked.scopeKey).filter(hasValidSnapshotShape).modify(record => {
        record.annotationSnapshot.annotations = record.annotationSnapshot.annotations.filter(note => !ids.has(note.id));
      });
      if (copies.size) await queueScoreDrafts(locked, copies);
      signal.throwIfAborted();
      return true;
    });
  }, { signal });
  if (!resolved) throw new Error("reader_sync_busy");
  if (targetId) requestOutboxRecovery();
}
