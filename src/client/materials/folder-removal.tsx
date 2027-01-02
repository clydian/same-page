import { useEffect, useState } from "react";
import { Button } from "react-aria-components";
import { useMessages } from "../../i18n";
import type { MaterialEntry } from "../../shared/drive-materials";
import { scoreDisplayName } from "../../shared/score-display-name";
import type { ScoreSummary } from "../../shared/scores";
import { LibraryTaskDialog } from "../score-library/library-task-dialog";
import type { MaterialWrite } from "./material-editor";
import { materialOwnerHeader, materialsPath, requestMaterial } from "./materials-api";

type Item = Pick<MaterialEntry, "id" | "name" | "updatedAt" | "kind" | "parentId" | "scoreId"> & { isSetlist: number };
type Props = {
  userId: string; choirId: string; busy: boolean; writable: boolean; error: string | null;
  onSave(write: MaterialWrite & { removalId: string }): Promise<void>; onClose(): void;
};

function useRemovalPreview(userId: string, path: string | undefined, body?: string) {
  const [rows, setRows] = useState<Item[] | null>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    void requestMaterial(path, { signal, method: body ? "POST" : "GET", body,
      headers: { ...materialOwnerHeader(userId), "Content-Type": "application/json" } })
      .then(response => response.json() as Promise<Item[]>)
      .then(items => { if (!controller.signal.aborted) setRows(items); })
      .catch(() => { if (!controller.signal.aborted) setRows(null); });
    return () => controller.abort();
  }, [userId, path, body]);
  return rows;
}

export function DeleteFolderDialog({ userId, choirId, entries, batch, scores, busy, writable, error, onSave, onClose }: Props & {
  entries: MaterialEntry[]; batch?: boolean; scores: Map<string, ScoreSummary>;
}) {
  const t = useMessages("library");
  const reader = useMessages("reader");
  const [requestId] = useState(() => crypto.randomUUID());
  const entry = entries[0];
  const selection = batch ? { parentId: entry.parentId, ids: entries.map(item => item.id) } : undefined;
  // Leaf entries already contain the complete snapshot. Match the SQL order
  // and let the same atomic write check their versions without another read.
  const needsTree = entries.some(item => item.kind === "folder");
  const preview = useRemovalPreview(userId, needsTree ? "/api" + materialsPath(choirId, batch ? undefined : entry.id) + "/removal" : undefined,
    JSON.stringify(selection));
  const rows = needsTree ? preview : entries.map(item => ({ ...item, isSetlist: 0 })).sort((a, b) => a.id < b.id ? -1 : 1);
  const byId = new Map(rows?.map(item => [item.id, item]));
  const valid = entries.every(item => {
    const root = byId.get(item.id);
    return root && root.updatedAt === item.updatedAt && root.parentId === item.parentId && root.kind === item.kind &&
      root.scoreId === item.scoreId && !!root.isSetlist === !!item.isSetlist;
  });
  const contents = rows?.filter(item => batch || item.id !== entry.id).map(item => {
    const score = item.scoreId && scores.get(item.scoreId);
    const names = [item.kind === "score" ? scoreDisplayName(score ? score.fileName : item.name) : item.name];
    let parent = item.parentId && byId.get(item.parentId);
    const inSetlist = parent && parent.isSetlist;
    while (parent && (batch || parent.id !== entry.id)) {
      names.unshift(parent.name);
      parent = parent.parentId && byId.get(parent.parentId);
    }
    // Group by path, preserving the preview order within each setlist.
    const path = names.join(" / ");
    return { item, path, sortKey: inSetlist ? names.slice(0, -1).join(" / ") + " / " : path };
  }).sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  return <LibraryTaskDialog title={reader("delete")} busy={busy} onClose={onClose}>
    {rows === undefined ? <p role="status">{t("materials.loading")}</p> : !valid || !contents ?
      <p role="alert">{t(rows ? "materials.conflict" : "materials.loadFailed")}</p> :
      contents.length === 0 ? <p>{t("materials.deleteFolder", { name: entry.name })}</p> : <>
        <p>{batch ? t("materials.deleteBatch", { count: contents.length }) : t("materials.deleteTree", { name: entry.name, count: contents.length })}</p>
        <ul className="setlist-score-names" style={{ maxHeight: "36vh", overflowY: "auto" }} tabIndex={0}>{contents.map(({ item, path }) =>
          <li key={item.id}><small>{item.isSetlist ? t("materials.setlist") : t(`materials.kind.${item.kind}`)}</small> {path}</li>)}</ul>
        {contents.some(({ item }) => item.kind === "score") && <p>{t("materials.keepOriginals")}</p>}
      </>}
    {error && <p role="alert">{error}</p>}
    <div className="material-actions">
      <Button className="secondary-button" isDisabled={busy} onPress={onClose}>{t("cancel")}</Button>
      <Button className="primary-button destructive-button" isDisabled={!valid || busy || !writable || !!error} onPress={() => rows && void onSave({
        method: batch ? "POST" : "DELETE", removalId: requestId, suffix: batch ? "/remove" : `/${entry.id}/tree`,
        body: JSON.stringify({ selection, requestId, previous: rows.map(row => [row.id, row.parentId, row.updatedAt, row.kind, row.scoreId, row.isSetlist]) }),
      })}>{reader("delete")}</Button>
    </div>
  </LibraryTaskDialog>;
}
