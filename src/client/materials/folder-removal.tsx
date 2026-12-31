import { useEffect, useState } from "react";
import { Button } from "react-aria-components";
import { useMessages } from "../../i18n";
import type { MaterialEntry } from "../../shared/drive-materials";
import { scoreDisplayName } from "../../shared/score-display-name";
import type { ScoreSummary } from "../../shared/scores";
import { LibraryTaskDialog } from "../score-library/library-task-dialog";
import type { MaterialWrite } from "./material-editor";
import { materialOwnerHeader, materialsPath, requestMaterial } from "./materials-api";

type Folder = Pick<MaterialEntry, "id" | "name" | "updatedAt">;
type Item = Folder & Pick<MaterialEntry, "kind" | "parentId" | "scoreId"> & { isSetlist: number };
type Props = {
  userId: string; choirId: string; busy: boolean; writable: boolean; error: string | null;
  onSave(write: MaterialWrite): Promise<void>; onClose(): void;
};

function useFolders<T>(userId: string, path: string) {
  const [rows, setRows] = useState<T[] | null>();
  useEffect(() => {
    const controller = new AbortController();
    void requestMaterial(path, { signal: controller.signal, headers: materialOwnerHeader(userId) })
      .then(response => response.json() as Promise<T[]>)
      .then(items => { if (!controller.signal.aborted) setRows(items); })
      .catch(() => { if (!controller.signal.aborted) setRows(null); });
    return () => controller.abort();
  }, [userId, path]);
  return rows;
}

export function DeleteFolderDialog({ userId, choirId, entry, scores, busy, writable, error, onSave, onClose }: Props & {
  entry: MaterialEntry; scores: Map<string, ScoreSummary>;
}) {
  const t = useMessages("library");
  const reader = useMessages("reader");
  const [requestId] = useState(() => crypto.randomUUID());
  const rows = useFolders<Item>(userId, "/api" + materialsPath(choirId, entry.id) + "/removal");
  const byId = new Map(rows?.map(item => [item.id, item]));
  const root = byId.get(entry.id);
  const valid = root && root.updatedAt === entry.updatedAt && root.parentId === entry.parentId;
  const contents = rows?.filter(item => item.id !== entry.id).map(item => {
    const score = item.scoreId && scores.get(item.scoreId);
    const names = [item.kind === "score" ? scoreDisplayName(score ? score.fileName : item.name) : item.name];
    let parent = item.parentId && byId.get(item.parentId);
    while (parent && parent.id !== entry.id) {
      names.unshift(parent.name);
      parent = parent.parentId && byId.get(parent.parentId);
    }
    return { item, path: names.join(" / ") };
  }).sort((a, b) => a.path.localeCompare(b.path));
  return <LibraryTaskDialog title={reader("delete")} busy={busy} onClose={onClose}>
    {rows === undefined ? <p role="status">{t("materials.loading")}</p> : !valid || !contents ?
      <p role="alert">{t(rows ? "materials.conflict" : "materials.loadFailed")}</p> :
      contents.length === 0 ? <p>{t("materials.deleteFolder", { name: entry.name })}</p> : <>
        <p>{t("materials.deleteTree", { name: entry.name, count: contents.length })}</p>
        <ul className="setlist-score-names" style={{ maxHeight: "36vh", overflowY: "auto" }} tabIndex={0}>{contents.map(({ item, path }) =>
          <li key={item.id}><small>{item.isSetlist ? t("materials.setlist") : t(`materials.kind.${item.kind}`)}</small> {path}</li>)}</ul>
        <p>{t("materials.recoveryHint")}</p>
      </>}
    {error && <p role="alert">{error}</p>}
    <div className="material-actions">
      <Button className="secondary-button" isDisabled={busy} onPress={onClose}>{t("cancel")}</Button>
      <Button className="primary-button" isDisabled={!valid || busy || !writable} onPress={() => rows && void onSave({
        method: "DELETE", suffix: `/${entry.id}/tree`,
        body: JSON.stringify({ requestId, previous: rows.map(row => [row.id, row.parentId, row.updatedAt]) }),
      })}>{reader("delete")}</Button>
    </div>
  </LibraryTaskDialog>;
}

export function RemovedFoldersDialog({ userId, choirId, busy, writable, error, onSave, onClose }: Props) {
  const t = useMessages("library");
  const rows = useFolders<Folder>(userId, "/api" + materialsPath(choirId) + "/removed");
  return <LibraryTaskDialog title={t("materials.removedFolders")} busy={busy} onClose={onClose}>
    {!rows?.length ? <p role="status">{t(rows ? "materials.empty" : rows === null ? "materials.loadFailed" : "materials.loading")}</p> :
      <ul className="setlist-score-names" style={{ maxHeight: "36vh", overflowY: "auto" }}>{rows.map(row => <li key={row.id}>
        {row.name} · {new Date(row.updatedAt).toLocaleString()} <Button className="secondary-button" isDisabled={!writable || busy}
          onPress={() => void onSave({ method: "POST", suffix: `/${row.id}/restore`, body: JSON.stringify({ updatedAt: row.updatedAt }) })}>
          {t("materials.restoreFolder")}</Button>
      </li>)}</ul>}
    {error && <p role="alert">{error}</p>}
    <div className="material-actions"><Button className="secondary-button" isDisabled={busy} onPress={onClose}>{t("close")}</Button></div>
  </LibraryTaskDialog>;
}
