import { useEffect, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { useMessages } from "../../i18n";
import type { MaterialDirectory, MaterialEntry } from "../../shared/drive-materials";
import type { ScoreSummary } from "../../shared/scores";
import { scoreDisplayName } from "../../shared/score-display-name";
import { OfflinePreparation } from "../offline/offline-score";
import { findVerifiedOfflineScore } from "../offline/offline-score-verification";
import { authenticatedLocalOwnerKey, createLocalWorkspace } from "../platform/local-workspace";
import { LibraryTaskDialog } from "../score-library/library-task-dialog";
import { captureNavigationIdentity } from "../settings/navigation-events";
import type { MaterialWrite } from "./material-editor";
import { sameOrder } from "./material-order";
import { readMaterialDirectory } from "./materials-cache";

type Props = { userId: string; choirId: string; writable: boolean; onClose(): void };

export function DeleteSetlistDialog({ userId, choirId, entry, busy, writable, error, onClose, onSave }: Props & {
  entry: MaterialEntry; busy: boolean; error: string | null; onSave(write: MaterialWrite): Promise<void>;
}) {
  const t = useMessages("library");
  const reader = useMessages("reader");
  const [previous, setPrevious] = useState<string[] | null>();
  useEffect(() => {
    const controller = new AbortController();
    void readMaterialDirectory(userId, choirId, entry.id, true, controller.signal, { requireFresh: true })
      .then(directory => {
        if (!controller.signal.aborted) setPrevious(directory?.ancestors.at(-1)?.isSetlist ? directory.items.map(item => item.id) : null);
      }).catch(() => { if (!controller.signal.aborted) setPrevious(null); });
    return () => controller.abort();
  }, [userId, choirId, entry.id]);
  return <LibraryTaskDialog size="compact" title={reader("delete")} busy={busy} onClose={onClose}>
    {previous && <p>{t("materials.deleteSetlist", { name: entry.name, count: previous.length })}</p>}
    {previous === undefined && <p role="status">{t("materials.loading")}</p>}
    {(error || previous === null) && <p role="alert">{error || t("materials.loadFailed")}</p>}
    <div className="material-actions">
      <Button className="secondary-button" isDisabled={busy} onPress={onClose}>{t("cancel")}</Button>
      <Button className="primary-button" isDisabled={!writable || busy || !previous} onPress={() => void onSave({
        method: "DELETE", suffix: `/${entry.id}?setlist=1`, body: JSON.stringify({ previous, updatedAt: entry.updatedAt }),
      })}>{reader("delete")}</Button>
    </div>
  </LibraryTaskDialog>;
}

export function SetlistOfflineDialog({ userId, choirId, folderId, refreshDirectory, refreshScores, items, scores, writable, onClose }: Props & {
  refreshScores(): Promise<ScoreSummary[] | undefined>;
  refreshDirectory(signal: AbortSignal): Promise<MaterialDirectory | undefined>;
  folderId: string; items: MaterialEntry[]; scores: Map<string, ScoreSummary>;
}) {
  const t = useMessages("library");
  const reader = useMessages("reader");
  const [result, setResult] = useState<{ order: string[]; verified: ScoreSummary[]; failed: string[] }>();
  const [phase, setPhase] = useState<"idle" | "running" | "unconfirmed" | "changed">("idle");
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  async function save() {
    if (operation.current || !writable) return;
    const controller = operation.current = new AbortController();
    const current = captureNavigationIdentity();
    const verified: ScoreSummary[] = [];
    const missing: string[] = [];
    setPhase("running");
    setResult(undefined);
    try {
      const fresh = await refreshDirectory(controller.signal);
      if (controller.signal.aborted || !current()) return;
      if (!fresh?.ancestors.at(-1)?.isSetlist) { setPhase("unconfirmed"); return; }
      const order = fresh.items.map(item => item.id);
      const originals = new Map(fresh.items.map(item => [item.scoreId, item]));
      let catalog = scores;
      if ([...originals.keys()].some(id => id && !scores.has(id))) {
        const latest = await refreshScores().catch(() => undefined);
        if (controller.signal.aborted || !current()) return;
        if (!latest) { setPhase("unconfirmed"); return; }
        catalog = new Map(latest.map(score => [score.id, score]));
      }
      for (const item of originals.values()) {
        if (controller.signal.aborted || !current()) return;
        const score = item.scoreId && catalog.get(item.scoreId);
        if (!score || score.choirId !== choirId) { missing.push(scoreDisplayName(item.name)); continue; }
        const workspace = createLocalWorkspace(authenticatedLocalOwnerKey(userId), choirId, score.id);
        try {
          const saved = await findVerifiedOfflineScore(workspace);
          if (controller.signal.aborted || !current()) return;
          if (saved?.versionId !== score.currentVersion.id) {
            const preparation = new OfflinePreparation(workspace, score, userId);
            try {
              const result = await preparation.prepare("explicit");
              if (result.phase !== "ready") { missing.push(scoreDisplayName(score.fileName)); continue; }
            } finally { preparation.dispose(); }
          }
          verified.push(score);
        } catch { missing.push(scoreDisplayName(score.fileName)); }
      }
      const local = await readMaterialDirectory(userId, choirId, folderId, false, controller.signal);
      if (!local?.ancestors.at(-1)?.isSetlist || !sameOrder(local.items, order)) setPhase("changed");
      else {
        setResult({ order, verified, failed: missing });
        setPhase("idle");
      }
    } catch { setPhase("changed"); }
    finally {
      operation.current = null;
    }
  }

  // Replacing a PDF changes neither the reference IDs nor their order. A
  // refresh can announce the replacement even after the last save finished.
  const running = phase === "running";
  const unconfirmed = phase === "unconfirmed";
  const stale = phase === "changed" || (result && (!sameOrder(items, result.order) || result.verified.some(score => !scores.has(score.id))));
  const updates = result?.verified.flatMap(saved => {
    const current = scores.get(saved.id);
    return current && current.currentVersion.id !== saved.currentVersion.id ? [current] : [];
  }) ?? [];
  const failed = result?.failed ?? [];
  const done = result && !updates.length && !failed.length;
  const message = stale ? t("materials.catalogChanged") : unconfirmed ? t("materials.unconfirmedSetlist") : running ? t("saving")
    : done && !result.order.length ? t("materials.emptySetlist") : done ? t("materials.offlineReady") : t("materials.offlineHint");
  return <LibraryTaskDialog title={t("materials.saveAll")} size="compact" onClose={onClose}>
    {!stale && updates.length > 0 ? <div role="status">
      <p>{t("materials.offlineUpdate", { count: updates.length })}</p>
      <ul className="setlist-score-names">{updates.map(score => <li key={score.id}>{scoreDisplayName(score.fileName)}</li>)}</ul>
    </div> : (stale || !failed.length) && <p role={stale || unconfirmed ? "alert" : "status"}>{message}</p>}
    {!stale && failed.length > 0 && <div role="alert">{t("materials.offlineFailed")}
      <ul className="setlist-score-names">{failed.map((name, i) => <li key={i}>{name}</li>)}</ul>
    </div>}
    <div className="material-actions">
      {stale || done ? <Button className="primary-button" onPress={onClose}>{stale ? t("close") : reader("done")}</Button> : <>
        <Button className="secondary-button" onPress={onClose}>{t("cancel")}</Button>
        {!running && <Button className="primary-button" isDisabled={!writable} onPress={() => void save()}>
          {unconfirmed || failed.length ? t("retry") : updates.length ? t("materials.saveLatest") : t("save")}
        </Button>}
      </>}
    </div>
  </LibraryTaskDialog>;
}
