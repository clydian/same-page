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
      <Button className="primary-button destructive-button" isDisabled={!writable || busy || !previous} onPress={() => void onSave({
        method: "DELETE", suffix: `/${entry.id}?setlist=1`, body: JSON.stringify({ previous, updatedAt: entry.updatedAt }),
      })}>{reader("delete")}</Button>
    </div>
  </LibraryTaskDialog>;
}

// Unlike an individual save, a batch owns its preparation only while the
// dialog is open. Releasing it leaves other readers and explicit saves alone.
async function saveOriginal(userId: string, score: ScoreSummary, signal: AbortSignal, current: () => boolean) {
  const workspace = createLocalWorkspace(authenticatedLocalOwnerKey(userId), score.choirId, score.id);
  const saved = await findVerifiedOfflineScore(workspace);
  if (signal.aborted || !current()) return false;
  if (saved?.versionId === score.currentVersion.id) return true;
  const preparation = new OfflinePreparation(workspace, score, userId);
  const release = () => preparation.dispose();
  signal.addEventListener("abort", release, { once: true });
  try {
    return (await preparation.prepare("automatic")).phase === "ready";
  } finally {
    signal.removeEventListener("abort", release);
    release();
  }
}

export function SetlistOfflineDialog({ userId, choirId, folderId, refreshDirectory, refreshScores, items, scores, writable, onClose }: Props & {
  refreshScores(): Promise<ScoreSummary[] | undefined>;
  refreshDirectory(signal: AbortSignal): Promise<MaterialDirectory | undefined>;
  folderId: string; items: MaterialEntry[]; scores: Map<string, ScoreSummary>;
}) {
  const t = useMessages("library");
  const reader = useMessages("reader");
  const [result, setResult] = useState<{ order: string[]; verified: ScoreSummary[]; failed: string[] }>();
  const [phase, setPhase] = useState<"idle" | "unconfirmed" | "changed" | { saved: number; total: number }>("idle");
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  function close() {
    operation.current?.abort();
    onClose();
  }

  async function save() {
    if (operation.current || !writable) return;
    const controller = operation.current = new AbortController();
    const current = captureNavigationIdentity();
    const active = () => !controller.signal.aborted && current();
    setPhase({ saved: 0, total: 0 });
    setResult(undefined);
    try {
      const fresh = await refreshDirectory(controller.signal);
      if (!active()) return;
      if (!fresh?.ancestors.at(-1)?.isSetlist) { setPhase("unconfirmed"); return; }
      const order = fresh.items.map(item => item.id);
      const originals = new Map(fresh.items.map(item => [item.scoreId, item]));
      // A replacement keeps both the score ID and the setlist order. Only a
      // fresh catalog can tell us whether an existing offline copy still matches.
      const latest = originals.size ? await refreshScores().catch(() => undefined) : [];
      if (!active()) return;
      if (!latest) { setPhase("unconfirmed"); return; }
      const catalog = new Map(latest.map(score => [score.id, score]));
      // Two workers share the unique originals. A slow PDF need not block the
      // next one, and failures stay in setlist order regardless of finish time.
      const pending = [...originals.values()].entries();
      const outcomes: (ScoreSummary | string)[] = [];
      let saved = 0;
      setPhase({ saved, total: originals.size });
      const worker = async () => {
        for (const [index, item] of pending) {
          if (!active()) return;
          const score = item.scoreId && catalog.get(item.scoreId);
          if (!score || score.choirId !== choirId) { outcomes[index] = scoreDisplayName(item.name); continue; }
          const ready = await saveOriginal(userId, score, controller.signal, current).catch(() => false);
          if (!active()) return;
          outcomes[index] = ready ? score : scoreDisplayName(score.fileName);
          if (ready) setPhase({ saved: ++saved, total: originals.size });
        }
      };
      await Promise.all([worker(), worker()]);
      if (!active()) return;
      const local = await readMaterialDirectory(userId, choirId, folderId, false, controller.signal);
      if (!active()) return;
      if (!local?.ancestors.at(-1)?.isSetlist || !sameOrder(local.items, order)) setPhase("changed");
      else {
        setResult({ order, verified: outcomes.filter(value => typeof value !== "string"),
          failed: outcomes.filter(value => typeof value === "string") });
        setPhase("idle");
      }
    } catch { if (active()) setPhase("changed"); }
    finally {
      operation.current = null;
    }
  }

  // Replacing a PDF changes neither the reference IDs nor their order. A
  // refresh can announce the replacement even after the last save finished.
  const running = typeof phase === "object";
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
  return <LibraryTaskDialog title={t("materials.saveAll")} size="compact" onClose={close}>
    {!stale && updates.length > 0 ? <div role="status">
      <p>{t("materials.offlineUpdate", { count: updates.length })}</p>
      <ul className="setlist-score-names">{updates.map(score => <li key={score.id}>{scoreDisplayName(score.fileName)}</li>)}</ul>
    </div> : (stale || !failed.length) && <p role={stale || unconfirmed ? "alert" : "status"}>
      {message}{running && phase.total > 0 && ` ${phase.saved} / ${phase.total}`}
    </p>}
    {!stale && failed.length > 0 && <div role="alert">{t("materials.offlineFailed")}
      <ul className="setlist-score-names">{failed.map((name, i) => <li key={i}>{name}</li>)}</ul>
    </div>}
    <div className="material-actions">
      {stale || done ? <Button className="primary-button" onPress={close}>{stale ? t("close") : reader("done")}</Button> : <>
        <Button className="secondary-button" onPress={close}>{t("cancel")}</Button>
        {!running && <Button className="primary-button" isDisabled={!writable} onPress={() => void save()}>
          {unconfirmed || failed.length ? t("retry") : updates.length ? t("materials.saveLatest") : t("save")}
        </Button>}
      </>}
    </div>
  </LibraryTaskDialog>;
}
