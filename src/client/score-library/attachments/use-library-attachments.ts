import { useLiveQuery } from "dexie-react-hooks";
import { attachmentWorkspace, readAttachmentDirectory, refreshLibraryAttachmentDirectories } from "./attachment-directory";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ScoreAttachment } from "../../../shared/attachments";
import type { ScoreSummary } from "../../../shared/scores";
import { isSettingsReadDenied } from "../../settings/settings-request";

const FRESH_MS = 30_000;
const MAX_SCORES = 100;
type ScoreRevision = [string, number, number | null];
const scoreRevision = (score: ScoreSummary): ScoreRevision => [score.id, score.updatedAt, score.attachmentCount ?? null];
type Entry = { revision: string; items: ScoreAttachment[]; readAt: number; attempt: number };
type Snapshot = { key: string; entries: Map<string, Entry>; failed: boolean | "denied"; refreshing: boolean };

// Cloud reads belong to one mounted drive view and access generation. The
// separately persisted directory is display metadata, never online authority.
class AttachmentMetadata {
  constructor(private choirId: string, private generation: string, private owner?: string) {}
  private entries = new Map<string, Entry>();
  private currentRead?: AbortController;
  private listeners = new Set<() => void>();
  private snapshot: Snapshot = { key: "", entries: new Map(), failed: false, refreshing: false };
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(key: string, failed: boolean | "denied", refreshing: boolean) {
    this.snapshot = { key, entries: new Map(this.entries), failed, refreshing };
    this.listeners.forEach(listener => listener());
  }
  private trim(visible: Set<string>) {
    for (const id of this.entries.keys()) {
      if (this.entries.size <= Math.max(MAX_SCORES, visible.size)) break;
      if (!visible.has(id)) this.entries.delete(id);
    }
  }
  pause() {
    for (const [id, entry] of this.entries) this.entries.set(id, { ...entry, readAt: -Infinity });
    this.publish(this.snapshot.key, this.snapshot.failed, false);
  }
  confirm(previous: ScoreSummary, score: ScoreSummary, attachment: ScoreAttachment) {
    this.currentRead?.abort();
    const prior = this.entries.get(score.id);
    // Only patch a complete matching list. A collapsed, unread directory
    // keeps its count and will be fetched normally on expansion.
    if (previous.attachmentCount && prior?.revision !== JSON.stringify(scoreRevision(previous))) return;
    const items = previous.attachmentCount && prior ? [...prior.items] : [];
    const index = items.findIndex(item => item.id === attachment.id);
    if (index === -1) items.push(attachment);
    else if (items[index].revision <= attachment.revision) items[index] = attachment;
    this.entries.set(score.id, { revision: JSON.stringify(scoreRevision(score)), items, readAt: -Infinity, attempt: -1 });
    this.publish(this.snapshot.key, false, true);
  }
  load(scoreKey: string, attempt: number) {
    const abort = this.currentRead = new AbortController();
    const rows = JSON.parse(scoreKey) as ScoreRevision[];
    const visible = new Set(rows.map(row => row[0]));
    this.trim(visible);
    const key = JSON.stringify([this.owner ?? null, this.generation, scoreKey, attempt]);
    const requested = rows.filter(row => {
      const cached = this.entries.get(row[0]);
      return !cached || cached.revision !== JSON.stringify(row) || cached.attempt !== attempt || Date.now() - cached.readAt >= FRESH_MS;
    });
    this.publish(key, false, requested.length > 0);
    void (async () => {
      for (let start = 0; start < requested.length; start += 100) {
        const batch = requested.slice(start, start + 100);
        const scores = batch.map(([id, updatedAt, count]) => ({ id, updatedAt, attachmentCount: count ?? undefined }));
        await refreshLibraryAttachmentDirectories(this.choirId, scores, this.owner, abort.signal, byScore => {
          if (abort.signal.aborted) return;
          for (const row of batch) {
            this.entries.delete(row[0]);
            this.entries.set(row[0], { revision: JSON.stringify(row), items: byScore.get(row[0]) ?? [], readAt: Date.now(), attempt });
          }
          this.trim(visible);
          this.publish(key, false, true);
        });
        if (abort.signal.aborted) return;
      }
      if (requested.length) this.publish(key, false, false);
    })().catch((error: unknown) => {
      if (abort.signal.aborted) return;
      const denied = isSettingsReadDenied(error);
      if (denied) this.entries.clear();
      this.publish(key, denied ? "denied" : true, false);
    });
    return () => abort.abort();
  }
}

export function useLibraryAttachments(choirId: string, scores: ScoreSummary[], active: boolean, generation: string, owner?: string, { includeEmpty = false, restore = scores } = {}) {
  const resource = useMemo(() => new AttachmentMetadata(choirId, generation, owner), [choirId, generation, owner]);
  const snapshot = useSyncExternalStore(resource.subscribe, resource.getSnapshot);
  const [attempt, setAttempt] = useState(0);
  const scoreKey = JSON.stringify(scores.filter(score => includeEmpty || (score.attachmentCount ?? 0) > 0).map(scoreRevision));
  const key = JSON.stringify([owner ?? null, generation, scoreKey, attempt]);
  // Collapsed rows may consult saved directories without expanding the cloud batch.
  const localKey = JSON.stringify(restore.filter(score => includeEmpty || score.attachmentCount !== 0).map(scoreRevision));
  const scope = JSON.stringify([owner, choirId, generation, localKey]);
  useEffect(() => {
    if (active) return resource.load(scoreKey, attempt);
    resource.pause();
  }, [resource, scoreKey, attempt, active]);
  const restored = useLiveQuery(async () => {
    const entries = new Map<string, Entry>();
    if (owner) for (const row of JSON.parse(localKey) as ScoreRevision[]) {
      const score = { id: row[0], updatedAt: row[1], attachmentCount: row[2] ?? undefined };
      const workspace = await attachmentWorkspace(owner, choirId, row[0]).catch(() => null);
      // A retained PDF has no attachment counters. Its saved list can still
      // populate the practice picker while cloud metadata is pending.
      const items = workspace ? await readAttachmentDirectory(workspace, score, score.attachmentCount === undefined).catch(() => null) : null;
      if (items) entries.set(row[0], { revision: JSON.stringify(row), items, readAt: 0, attempt: -1 });
    }
    return { scope, entries };
  }, [owner, choirId, scope, localKey]);
  const current = active && snapshot.key === key ? snapshot : undefined;
  const visible = new Map<string, Entry>();
  for (const row of JSON.parse(localKey) as ScoreRevision[]) {
    if (current?.failed === "denied") break;
    const revision = JSON.stringify(row);
    const fresh = snapshot.entries.get(row[0]);
    const cached = fresh?.revision === revision ? fresh : restored?.scope === scope ? restored.entries.get(row[0]) : undefined;
    if (cached?.revision === revision) visible.set(row[0], cached);
  }
  const statusFor = (scoreId: string) => visible.has(scoreId) ? "ready" : !active ? owner && restored?.scope !== scope ? "loading" : "unavailable" : current?.failed ? "error" : "loading";
  let allItems: ScoreAttachment[] | undefined;
  return {
    get items() { return allItems ??= [...visible.values()].flatMap(entry => entry.items); },
    itemsFor: (scoreId: string): readonly ScoreAttachment[] => visible.get(scoreId)?.items ?? [],
    statusFor,
    restoring: restored?.scope !== scope,
    loading: active && scores.some(score => (score.attachmentCount ?? 0) > 0 && statusFor(score.id) === "loading"),
    pending: active && (!current || current.refreshing),
    refreshing: current?.refreshing ?? false, error: Boolean(current?.failed), denied: current?.failed === "denied",
    confirm: (previous: ScoreSummary, score: ScoreSummary, attachment: ScoreAttachment) => {
      resource.confirm(previous, score, attachment);
      setAttempt(value => value + 1);
    },
    retry: () => setAttempt(value => value + 1),
  };
}
