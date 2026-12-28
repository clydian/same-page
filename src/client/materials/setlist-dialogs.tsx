import { useEffect, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { useMessages } from "../../i18n";
import type { MaterialEntry } from "../../shared/drive-materials";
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

export function SetlistOfflineDialog({ userId, choirId, folderId, items, scores, writable, onClose }: Props & {
  folderId: string; items: MaterialEntry[]; scores: Map<string, ScoreSummary>;
}) {
  const t = useMessages("library");
  const reader = useMessages("reader");
  // Work once per original, even for encores. Keep the displayed order as the
  // baseline so a partial or stale catalog never earns a success message.
  const [snapshot] = useState(() => ({
    order: items.map(item => item.id),
    originals: [...new Map(items.map(item => [item.scoreId, item])).values()],
  }));
  const count = snapshot.originals.length;
  const [verified, setVerified] = useState<ScoreSummary[]>([]);
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState<string[]>();
  const [changed, setChanged] = useState(false);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  async function save() {
    if (operation.current || !writable) return;
    const controller = operation.current = new AbortController();
    const current = captureNavigationIdentity();
    const missing: string[] = [];
    setRunning(true);
    setFailed(undefined);
    setVerified([]);
    setChanged(false);
    try {
      for (const item of snapshot.originals) {
        if (controller.signal.aborted || !current()) return;
        const score = item.scoreId && scores.get(item.scoreId);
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
          setVerified(previous => [...previous, score]);
        } catch { missing.push(scoreDisplayName(score.fileName)); }
      }
      const local = await readMaterialDirectory(userId, choirId, folderId, false, controller.signal);
      if (!local?.ancestors.at(-1)?.isSetlist || !sameOrder(local.items, snapshot.order)) setChanged(true);
      setFailed(missing);
    } catch { setChanged(true); }
    finally {
      operation.current = null;
      if (!controller.signal.aborted) setRunning(false);
    }
  }

  // Replacing a PDF changes neither the reference IDs nor their order. A
  // refresh can announce the replacement even after the last save finished.
  const outdated = verified.filter(score => scores.get(score.id)?.currentVersion.id !== score.currentVersion.id);
  const ready = verified.length - outdated.length;
  const stale = changed || !sameOrder(items, snapshot.order) || verified.some(score => !scores.has(score.id));
  const done = !stale && ready === count && failed?.length === 0;
  const saveLabel = running ? t("saving") : failed?.length ? t("retry")
    : outdated.length ? t("offlineScoreControlUpdateOfflineCopy") : t("save");
  return <LibraryTaskDialog title={t("materials.saveAll")} size="compact" onClose={onClose}>
    <p>{t("materials.offlineHint", { count })}</p>
    {(running || failed) && <p role="status">{t("materials.offlineReady", { ready, count })}</p>}
    {stale && <p role="alert">{t("materials.catalogChanged")}</p>}
    {!stale && outdated.length > 0 && <div role="status">{reader("olderOfflineCopyAvailable")}
      <ul>{outdated.map(score => <li key={score.id}>{scoreDisplayName(score.fileName)}</li>)}</ul>
    </div>}
    {!!failed?.length && <div role="alert">{t("materials.saveFailed")}<ul>{failed.map((name, i) => <li key={i}>{name}</li>)}</ul></div>}
    <div className="material-actions">
      {!done && <Button className="secondary-button" onPress={onClose}>{t("cancel")}</Button>}
      <Button className="primary-button" isDisabled={!done && (running || !writable || stale)} onPress={() => done ? onClose() : void save()}>
        {done ? reader("done") : saveLabel}
      </Button>
    </div>
  </LibraryTaskDialog>;
}
