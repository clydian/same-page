import {
  ArrowDown, ArrowUp, ChevronRight, CircleMinus, Download, File, FileAudio, FileStack, FileText, Folder, FolderPlus, Image, Link2, ListOrdered, ListMusic, ListChecks, MoreHorizontal, Pencil, Trash2, Upload,
} from "lucide-react";
import { lazy, Suspense, type ReactNode, useLayoutEffect, useEffect, useRef, useState } from "react";
import { Button, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { createPortal } from "react-dom";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useMessages } from "../../i18n";
import { isMaterialPdf, materialEntrySchema, type MaterialDirectory, type MaterialEntry } from "../../shared/drive-materials";
import type { DriveCapabilities } from "../../shared/drive-permissions";
import { scoreDisplayName } from "../../shared/score-display-name";
import type { ScoreSummary } from "../../shared/scores";
import { FloatingAddButton } from "../components/floating-add-button";
import { LoadingStatus } from "../components/loading-status";
import { Menu } from "../navigation/overlays";
import { readerHref } from "../reader/reader-entry";
import { driveCacheOwnerKey } from "../score-library/drive-library-cache";
import { sharedDriveLibrary } from "../score-library/shared-drive-library";
import { formatBytes } from "../score-library/library-format";
import { LibraryTaskDialog, LibraryTaskLoading } from "../score-library/library-task-dialog";
import { PdfFileIcon } from "../score-library/pdf-file-icon";
import { FileOpenButton, FileOpenLink } from "../score-library/file-open-link";
import { FileRowMenu } from "../score-library/file-row-menu";
import { captureNavigationIdentity } from "../settings/navigation-events";
import { holdUpdate } from "../updates/update-safety";
import { MaterialEditor, MaterialScorePicker, type MaterialKind, type MaterialWrite } from "./material-editor";
import { MaterialFileDialog } from "./material-file-dialog";
import { materialCategory } from "./material-file-format";
import { materialFilePath, MaterialRequestError, materialsPath, requestMaterial } from "./materials-api";
import { appendScoreReceipts, applyMaterialReceipt, captureMaterialReceipt, forgetRemovedMaterial, readMaterialDirectory, reconcileMaterialPath, relocateDirectory, renameMaterialAncestor } from "./materials-cache";
import { sortMaterials, type MaterialsSortPreference } from "./materials-view-state";
import { MaterialOrderControls } from "./material-order-controls";
import { useMaterialOrder } from "./use-material-order";
import { SetlistOfflineDialog, DeleteSetlistDialog } from "./setlist-dialogs";
import { DeleteFolderDialog } from "./folder-removal";
import "./materials.css";

const MoveDialog = lazy(() => import("./move-dialog"));
const FolderExportDialog = lazy(() => import("./folder-export-dialog"));
const kindOptions = [
  { kind: "file", Icon: Upload },
  { kind: "folder", Icon: FolderPlus },
  { kind: "setlist", Icon: ListMusic },
  { kind: "text", Icon: FileText },
  { kind: "link", Icon: Link2 },
  { kind: "score", Icon: FileStack },
] as const;
type Task = { action: "deleteBatch"; entries: MaterialEntry[] } | { action: "move"; entries: MaterialEntry[]; batch?: boolean } | { action: "select"; ids: string[] } | { action: "choose" | "export" | "offline" } | { action: "add"; kind: MaterialKind; isSetlist?: boolean } |
  { action: "edit" | "remove" | "view"; entry: MaterialEntry };

function reconcilePath(directories: Map<string | undefined, MaterialDirectory>, result: MaterialDirectory) {
  if (!result.ancestors.length) return;
  for (const [id, saved] of directories) directories.set(id, reconcileMaterialPath(saved, result.ancestors));
}

export function MaterialsView({ rootActions, reconnect, choirId, folderId, userId, sessionId, directories, search, sort, reordering,
  onReorderingChange, onManualOrderSaved, writable, capabilities, canArrangeSetlists, scores, scoreActions, onFolderOpen, onDirectoryChange }: {
  rootActions?: HTMLElement | null;
  reconnect?(): Promise<void>;
  choirId: string; folderId?: string; userId: string; sessionId: string | null; directories: Map<string | undefined, MaterialDirectory>; search: string;
  sort: MaterialsSortPreference; reordering: boolean; onReorderingChange(active: boolean): void; onManualOrderSaved(): void;
  scoreActions(score: ScoreSummary, content: ReactNode, rowId: string): { controls: ReactNode; rows: ReactNode; link: ReactNode };
  onFolderOpen(): void;
  onDirectoryChange(directory?: MaterialDirectory): void;
  writable: boolean; capabilities: DriveCapabilities; canArrangeSetlists?: boolean; scores: ScoreSummary[];
}) {
  const t = useMessages("library");
  const navigate = useNavigate();
  const reader = useMessages("reader");
  const [directory, setDirectory] = useState(() => directories.get(folderId));
  const [preview, setPreview] = useState<MaterialDirectory>();
  const reading = useRef<AbortController | null>(null);
  const [loadIssue, setLoadIssue] = useState<number | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [issue, setIssue] = useState<MaterialRequestError | Error | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const operation = useRef<AbortController | null>(null);
  const folderControl = useRef<HTMLButtonElement>(null);
  const restoreFolderFocus = useRef(false);
  const arrange = writable && !!canArrangeSetlists;
  const upload = writable && capabilities.operations.operations.includes("uploadFiles");
  const modify = writable && capabilities.operations.operations.includes("modifyFiles");
  const trash = writable && capabilities.operations.operations.includes("trashFiles");
  const base = `/api${materialsPath(choirId)}`;
  const scoresById = new Map(scores.map(score => [score.id, score]));
  const query = search.trim().toLocaleLowerCase();
  const displayed = directory ?? preview;
  useLayoutEffect(() => {
    onDirectoryChange(displayed);
    return () => onDirectoryChange(undefined);
  }, [displayed, onDirectoryChange]);
  const location = useLocation();
  const eventMaterial = location.state?.eventMaterial;
  const entry = eventMaterial ? directory?.items.find(item => item.id === eventMaterial) : undefined;
  const [openedFromEvent, setOpenedFromEvent] = useState<string>();
  if (entry && openedFromEvent !== location.key) {
    setOpenedFromEvent(location.key);
    if (entry.kind === "text" || entry.kind === "file") setTask({ action: "view", entry });
  }
  const eventLink = useRef<HTMLAnchorElement>(null);
  const eventLinkId = entry?.kind === "link" ? entry.id : undefined;
  useEffect(() => {
    const link = eventLink.current;
    if (!link) return;
    // The parent restores the directory viewport when it receives this listing.
    const frame = requestAnimationFrame(() => {
      if (link !== eventLink.current || document.activeElement !== document.body) return;
      link.focus({ preventScroll: true });
      link.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [eventLinkId, location.key]);
  const currentFolder = displayed?.ancestors.at(-1);
  const setlist = currentFolder?.isSetlist;
  const canAdd = upload || (arrange && !!setlist);
  const canEdit = modify || (arrange && !!setlist);
  const canDelete = trash || (arrange && !!setlist);
  const canRename = (entry: MaterialEntry) => modify || (arrange && !!entry.isSetlist);
  const items = displayed?.items ?? [];
  const pdfs = items.filter(isMaterialPdf);
  const canReorder = !query && canEdit && items.length > 1;
  const errors = issue instanceof MaterialRequestError ? issue : null;
  const editConflict = task?.action === "edit" && errors?.code === "material_conflict";
  const message = issue && t(editConflict ? "materials.editConflict" : errors?.code === "material_conflict" ? "materials.conflict" :
    errors?.code === "choir_storage_quota_exceeded" || errors?.code === "platform_storage_limit_reached" ? "materials.quota" : "materials.saveFailed");

  useEffect(() => {
    const controller = new AbortController();
    reading.current = controller;
    const active = captureNavigationIdentity();
    let published = false;
    const showDirectory = (result: MaterialDirectory, fresh = false) => {
      if (controller.signal.aborted || (writable && !active())) return;
      published = true;
      if (fresh) reconcilePath(directories, result);
      directories.set(folderId, result);
      setDirectory(result);
      setPreview(undefined);
      setLoadIssue(null);
      setTask(current => {
        if (current?.action !== "view") return current;
        const entry = result.items.find(item => item.id === current.entry.id && item.kind === current.entry.kind);
        if (!entry) return null;
        // Update open text in place without restarting unchanged file viewers.
        if (entry.kind === "text") return { action: "view", entry };
        return entry.updatedAt === current.entry.updatedAt ? current : null;
      });
    };
    void readMaterialDirectory(userId, choirId, folderId, writable, controller.signal, {
      current: writable ? directories.get(folderId) : undefined,
      preview: sessionId ? { sessionId, show(saved) {
        setPreview(saved);
        if (!saved) setTask(current => current?.action === "view" ? null : current);
      } } : undefined,
      onFresh: result => showDirectory(result, true),
    }).then(result => {
      if (published || controller.signal.aborted || (writable && !active())) return;
      if (result && "pathsOnly" in result) {
        setDirectory(undefined);
        setPreview(result);
        setLoadIssue(null);
      } else if (result) showDirectory(result);
      else {
        setPreview(undefined);
        directories.delete(folderId);
        setDirectory(undefined);
        setLoadIssue(0);
        setTask(current => current?.action === "view" ? null : current);
      }
    }).catch(error => {
      if (controller.signal.aborted || (writable && !active())) return;
      setLoadIssue(error instanceof MaterialRequestError ? error.status : 0);
      if (error instanceof MaterialRequestError && [401, 403, 404].includes(error.status)) {
        if (error.status === 404) directories.delete(folderId);
        else directories.clear();
        setDirectory(undefined);
        setPreview(undefined);
        setTask(null);
      }
    });
    return () => controller.abort();
  }, [choirId, folderId, attempt, directories, userId, sessionId, writable]);
  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    if (!writable || task?.action === "move") return;
    const refresh = () => {
      if (!operation.current && !document.hidden) setAttempt(value => value + 1);
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [writable, task?.action]);
  useEffect(() => {
    if (!restoreFolderFocus.current) return;
    // Wait for the menu overlay to release focus before focusing its replacement.
    const frame = requestAnimationFrame(() => {
      restoreFolderFocus.current = false;
      folderControl.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [reordering]);

  function show(next: Task | null) {
    if (next?.action === "move") reading.current?.abort();
    setIssue(null);
    setTask(next);
  }

  function retryDirectory() {
    reading.current?.abort();
    setLoadIssue(null);
    setAttempt(value => value + 1);
  }

  function denyPreview(status: number) {
    if (directory || task?.action !== "view") return;
    // A pending directory started before this denial. It cannot readmit
    // the deleted file or restore a removed member's directory.
    if (status === 404) {
      setPreview(saved => saved && { ...saved, items: saved.items.filter(item => item.id !== task.entry.id) });
      retryDirectory();
      return;
    }
    reading.current?.abort();
    directories.clear();
    setPreview(undefined);
    setLoadIssue(status);
    setTask(null);
  }

  async function refreshDirectory(signal: AbortSignal) {
    // An older background read must not overwrite the explicit refresh.
    reading.current?.abort();
    const active = captureNavigationIdentity();
    try {
      const fresh = await readMaterialDirectory(userId, choirId, folderId, true, signal, { requireFresh: true });
      if (!fresh || signal.aborted || !active()) return;
      reconcilePath(directories, fresh);
      directories.set(folderId, fresh);
      setDirectory(fresh);
      setLoadIssue(null);
      return fresh;
    } catch (error) {
      if (signal.aborted || !active() || !(error instanceof MaterialRequestError && error.confirmedDenial)) return;
      if (error.status === 404) directories.delete(folderId);
      else directories.clear();
      setDirectory(undefined);
      setLoadIssue(error.status);
      show(null);
    }
  }

  async function reloadEdit() {
    if (task?.action !== "edit" || !canRename(task.entry) || operation.current) return;
    const controller = operation.current = new AbortController();
    setBusy(true);
    try {
      const fresh = await refreshDirectory(controller.signal);
      if (!fresh) return;
      const latest = fresh.items.find(item => item.id === task.entry.id && item.kind === task.entry.kind);
      if (!latest || latest.updatedAt <= task.entry.updatedAt) return;
      show({ action: "edit", entry: latest });
      return latest;
    } finally {
      operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function confirmEntry(id: string, value: unknown) {
    if (task && task.action !== "edit" && task.action !== "add") return;
    const parsed = materialEntrySchema.safeParse(value);
    if (!parsed.success) return;
    const entry = parsed.data;
    if (entry.id !== id || entry.parentId !== (folderId ?? null)) return;
    const created = task?.action !== "edit";
    if (task?.action === "edit") {
      if (task.entry.kind !== entry.kind || task.entry.updatedAt >= entry.updatedAt) return;
    } else if ((task?.action === "add" ? task.kind : "score") !== entry.kind) return;
    const current = directories.get(folderId);
    if (!current) return;
    const next = applyMaterialReceipt(current, entry, created);
    if (next === current) return;
    directories.set(folderId, next);
    setDirectory(next);
    if (!created && entry.kind === "folder") {
      for (const [key, saved] of directories) {
        const renamed = renameMaterialAncestor(saved, entry);
        if (renamed !== saved) directories.set(key, renamed);
      }
    }
    return { entry, created };
  }

  function removeReferences(ids: string[]) {
    return mutate({ suffix: "/remove-scores", method: "POST", removedIds: ids,
      body: JSON.stringify({ parentId: folderId ?? null, ids }) });
  }

  async function mutate({ suffix, method, body, entryId, references, removedIds, onSaved, removalId }: MaterialWrite & { removalId?: string }) {
    const addingScores = task?.action === "add" && task.kind === "score";
    if (operation.current || !writable || (addingScores && !canAdd) || (removedIds && !canDelete) || (removalId && !trash)) return;
    const controller = operation.current = new AbortController();
    const release = holdUpdate();
    setBusy(true);
    setIssue(null);
    try {
      const active = captureNavigationIdentity();
      const persist = (entryId || references) && captureMaterialReceipt(userId, choirId, controller.signal).catch(() => null);
      const path = entryId ? suffix + (suffix.includes("?") ? "&" : "?") + "receipt=entry" : suffix;
      const response = await requestMaterial(base + path, {
        method, body, signal: removalId || removedIds ? AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) : controller.signal,
        headers: { "X-Same-Page-Owner-User-Id": userId, ...(typeof body === "string" ? { "Content-Type": "application/json" } : {}) },
      });
      if (removalId && (response.status !== 204 || response.headers.get("X-Same-Page-Removal-Id") !== removalId)) {
        throw new Error("unconfirmed_removal");
      }
      // Legacy Workers return 204 or just an id. A missing receipt never
      // turns an accepted write into a retry or invents a local revision.
      const receipt = (entryId || references || removedIds) && response.status !== 204 ? await response.json().catch(() => null) : null;
      if (controller.signal.aborted) return;
      if (!active()) {
        setTask(null);
        setAttempt(value => value + 1);
        return;
      }
      // A read issued before this write can no longer replace the directory.
      reading.current?.abort();
      if (references) {
        const entries = materialEntrySchema.array().parse(receipt?.entries);
        const requested = new Map(references.map(row => [row.scoreId, row.id]));
        if (entries.some(entry => entry.kind !== "score" || entry.parentId !== (folderId ?? null) ||
          !entry.scoreId || !requested.has(entry.scoreId) || (setlist && requested.get(entry.scoreId) !== entry.id))) throw new Error("invalid_score_receipt");
        const current = directories.get(folderId);
        if (current) {
          const next = appendScoreReceipts(current, entries);
          directories.set(folderId, next);
          setDirectory(next);
        }
        if (persist) void persist.then(save => save?.(entries, true));
        if (new Set(entries.map(entry => entry.scoreId)).size !== requested.size) {
          throw new MaterialRequestError(409, "material_scores_incomplete");
        }
      } else if (entryId && receipt?.entry) {
        const confirmed = confirmEntry(entryId, receipt.entry);
        if (confirmed && persist) void persist.then(save => save?.(confirmed.entry, confirmed.created));
      }
      if (removedIds || removalId || (method === "DELETE" && task?.action === "remove")) {
        const batch = task?.action === "deleteBatch" ? task.entries : undefined;
        const entry = task?.action === "remove" ? task.entry : batch?.[0] ?? items.find(item => item.id === removedIds?.[0]);
        const ids = new Set(removedIds ?? batch?.map(item => item.id) ?? (entry ? [entry.id] : []));
        if (!entry || (removedIds && (!Array.isArray(receipt?.ids) || receipt.ids.length !== ids.size ||
          new Set(receipt.ids).size !== ids.size || receipt.ids.some((id: string) => !ids.has(id))))) {
          throw new Error("invalid_removal_receipt");
        }
        for (const [id, saved] of directories) {
          if ((id && ids.has(id)) || saved.ancestors.some(folder => ids.has(folder.id))) directories.delete(id);
        }
        const current = directories.get(folderId);
        if (current) {
          const next = { ...current, items: current.items.filter(item => !ids.has(item.id)) };
          directories.set(folderId, next);
          setDirectory(next);
        }
        await forgetRemovedMaterial(userId, choirId, entry, controller.signal, ids).catch(() => {});
      }
      if (task?.action === "add" && task.isSetlist && entryId && receipt?.id === entryId) {
        onFolderOpen();
        void navigate(materialsPath(choirId, entryId));
      }
      onSaved?.();
      setTask(null);
      setAttempt(value => value + 1);
    } catch (error) {
      if (controller.signal.aborted) return;
      setIssue(error instanceof Error ? error : new Error());
      if (removedIds) {
        // A disconnect can hide a committed removal. Only a fresh read can confirm it.
        const fresh = await refreshDirectory(AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]));
        if (fresh && !fresh.items.some(item => removedIds.includes(item.id))) show(null);
        return;
      }
      // A conflicting edit refreshes on explicit reload or close, keeping the draft in place.
      if (removalId || addingScores || (error instanceof MaterialRequestError && (error.status === 403 || error.status === 409 && task?.action !== "edit"))) {
        setAttempt(value => value + 1);
      }
    } finally {
      operation.current = null;
      release();
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function changeReordering(active: boolean) {
    restoreFolderFocus.current = true;
    onReorderingChange(active);
  }

  function move(index: number, delta: number) {
    const destination = index + delta;
    if (destination < 0 || destination >= items.length) return;
    const ordered = [...items];
    [ordered[index], ordered[destination]] = [ordered[destination], ordered[index]];
    void mutate({ suffix: "/order", method: "PUT", body: JSON.stringify({
      parentId: folderId ?? null, previous: items.map(item => item.id), order: ordered.map(item => item.id),
    }), onSaved: () => {
      if (directory) {
        const next = { ...directory, items: ordered };
        directories.set(folderId, next);
        setDirectory(next);
      }
      onManualOrderSaved();
    } });
  }

  const order = useMaterialOrder({
    userId, choirId, folderId, active: reordering && !!setlist, canEdit, change: changeReordering,
    publish(update) {
      reading.current?.abort();
      const current = directories.get(folderId);
      if (!current) return;
      const next = update(current);
      directories.set(folderId, next);
      setDirectory(next);
    },
    refresh: () => setAttempt(value => value + 1),
  });


  const filteredItems = items.filter(item => displayName(item, scoresById).toLocaleLowerCase().includes(query));
  // Manual edits and export use the saved sequence, independently of display sorting.
  const shownItems = order.items ?? (setlist || (reordering && canReorder)
    ? filteredItems : sortMaterials(filteredItems, sort, item => displayName(item, scoresById)));
  const canMove = (item: MaterialEntry) => !setlist && canRename(item);
  const selectable = shownItems.filter(item => canMove(item) || canDelete);
  const canSelect = directory && selectable.length > 0;
  const selectItems = () => show({ action: "select", ids: [] });
  const selecting = task?.action === "select" ? task.ids.filter(id => selectable.some(item => item.id === id)) : null;
  const selected = items.filter(item => selecting?.includes(item.id));
  const staleSelection = task?.action === "select" && task.ids.length !== selected.length;
  const referencesOnly = selected.length > 0 && selected.every(item => item.kind === "score");
  const removeLabel = t(setlist ? "materials.removeMusic" : "materials.removeReferences");
  const backgroundFailure = displayed && (loadIssue === 0 || (loadIssue !== null && loadIssue >= 500));
  const available = loadIssue !== 401 && loadIssue !== 403 && loadIssue !== 404;
  const selectionDisabled = busy || !directory || !available || !selected.length || staleSelection;
  return <>
    <main className="page-shell file-library materials-library" data-update-busy={reordering || task || busy ? "true" : undefined}>
      {order.items ? <header className="material-order-header">
        <Button className="material-folder-done" isDisabled={order.saving} onPress={() => order.leave()}>{t("cancel")}</Button>
        <h1><span>{currentFolder?.name}</span></h1>
        <Button ref={folderControl} className="material-folder-done" isDisabled={order.saving}
          onPress={() => order.conflict ? order.leave() : void order.finish()}>
          {order.conflict ? t("materials.reloadLatest") : order.saving ? t("saving") : order.failed ? t("retry") : reader("done")}
        </Button>
        {displayed && (order.failed || order.conflict || (writable && !canEdit)) && <p role="alert">
          {order.conflict ? t("materials.orderConflict")
            : order.failed === "denied" || (writable && !canEdit) ? t("settingsMutationOperationPermissionHasBeen")
            : t("materials.saveFailed")}
        </p>}
        <span className="visually-hidden" role="status">{order.moved && t("materials.dragOrder", order.moved)}</span>
        {order.selected !== undefined && <small role="status">{t("materials.tapTarget", { position: order.selected + 1 })}</small>}
      </header> : folderId && <div className="material-folder-header">
        <nav className="material-breadcrumbs" aria-label={t("materials.path")}>
          <Link state={{ materialBreadcrumb: true }} to={materialsPath(choirId)}>{t("materials.title")}</Link>
          {displayed?.ancestors.map(({ id, name }) => <span key={id}>
            <ChevronRight size={14} aria-hidden="true" />
            {id === folderId ? <strong aria-current="page">{name}</strong> : <Link state={{ materialBreadcrumb: true }} to={materialsPath(choirId, id)}>{name}</Link>}
          </span>)}
        </nav>
        {currentFolder && directory && (reordering
          ? <Button ref={folderControl} className="material-folder-done" isDisabled={busy} onPress={() => changeReordering(false)}>{reader("done")}</Button>
          : (canSelect || canReorder || pdfs.length > 0) && <MenuTrigger>
            <Button ref={folderControl} className="file-menu-button material-folder-menu-trigger" aria-label={t("materials.folderActions")} isDisabled={busy}>
              <MoreHorizontal size={20} aria-hidden="true" />
            </Button>
            <Popover className="file-menu-popover material-folder-menu" placement="bottom end">
              <Menu aria-label={t("materials.folderActions")} onAction={action => {
                if (action === "select") selectItems();
                if (action === "order") {
                  if (setlist) order.start(items);
                  else changeReordering(true);
                }
                if (action === "offline") show({ action: "offline" });
                if (action === "export") show({ action: "export" });
              }}>
                {canSelect && <MenuItem id="select"><ListChecks size={17} aria-hidden="true" />{t("materials.select")}</MenuItem>}
                {canReorder && <MenuItem id="order"><ListOrdered size={17} aria-hidden="true" />{t("materials.order")}</MenuItem>}
                {setlist && writable && items.length > 0 && <MenuItem id="offline"><Download size={17} aria-hidden="true" />{t("materials.saveAll")}</MenuItem>}
                {pdfs.length > 0 && <MenuItem id="export"><FileStack size={17} aria-hidden="true" />{t("materials.export")}</MenuItem>}
              </Menu>
            </Popover>
          </MenuTrigger>)}
      </div>}
      {!folderId && rootActions && canSelect && createPortal(
        <Button className="file-menu-button" aria-label={t("materials.select")} isDisabled={busy} onPress={selectItems}>
          <ListChecks size={20} aria-hidden="true" />
        </Button>, rootActions)}
      {!displayed && loadIssue === null && <LoadingStatus page>{t("materials.loading")}</LoadingStatus>}
      {loadIssue !== null && !backgroundFailure && <div role="alert" className="material-load-error">
        <p>{t(loadIssue === 401 || loadIssue === 403 ? "materials.membersOnly" : loadIssue === 404 ? "materials.folderMissing" : writable ? "materials.loadFailed" : "materials.onlineOnly")}</p>
        {writable && available && <Button className="secondary-button" onPress={retryDirectory}>{t("retry")}</Button>}
      </div>}
      {directory && eventMaterial && eventMaterial !== folderId && !entry && !query && loadIssue === null &&
        <p role="status">{t("materials.noMatch")}</p>}
      {!task && message && <p role="alert">{message}</p>}
      {displayed && (shownItems.length ? <ul className="file-list library-workspace material-list" aria-label={t("materials.title")}>
        {shownItems.map((item, position) => {
          const name = displayName(item, scoresById);
          const score = item.scoreId ? scoresById.get(item.scoreId) : undefined;
          const index = order.items || (setlist && !query) ? position : items.indexOf(item);
          const linkUrl = item.kind === "link" ? item.url : null;
          const detail = item.kind === "score" && !score ? t("materials.scoreMissing")
            : item.isSetlist ? t("materials.setlist") : item.kind === "file" ? formatBytes(item.sizeBytes) : t(`materials.kind.${item.kind}`);
          const content = <>{setlist ? <span className="setlist-number">{index + 1}</span> : <MaterialIcon entry={item} />}<span className="file-row__info">
            <span className="file-row__name">{name}</span>
            {(!setlist || !score) && <small className="file-row__size" data-link-kind={linkUrl ? detail : undefined}>
              {linkUrl ? <span className="material-link-url">{linkUrl}</span> : detail}
            </small>}
          </span></>;
          if (order.items) return <li className="file-row material-row material-order-row" key={item.id}>
            {content}
            <MaterialOrderControls selected={order.selected === index} onSelect={to => order.select(to, displayName(shownItems[order.selected ?? to], scoresById))} name={name} index={index} count={shownItems.length}
              disabled={order.saving || order.conflict || (writable && !canEdit)} move={(from, to) => order.move(from, to, name)} />
          </li>;

          const ordering = reordering && canReorder;
          const actions = score && item.kind === "score" && !ordering ? scoreActions(score, content, item.id) : null;
          // The local copy is read-only. No external URLs or mutations.
          if (!directory && !actions) return <li className="file-row material-row" key={item.id}>
            {item.kind === "folder" ? <Link className="file-row__open" onClick={onFolderOpen} to={materialsPath(choirId, item.id)}>{content}</Link>
              : item.kind === "text" || item.kind === "file"
                ? <button type="button" className="file-row__open material-open" onClick={() => show({ action: "view", entry: item })}>{content}</button>
                : <div className="file-row__open" aria-disabled="true">{content}</div>}
          </li>;
          const hasActions = directory && !ordering && (!setlist || item.kind !== "score") && (writable && item.kind === "file" || canRename(item) || canDelete);
          const row = <>
            <FileRowMenu label={t("materials.actions", { name })} disabled={busy} onAction={action => {
              if (action === "move") show({ action, entries: [item] });
              if (action === "edit" || action === "remove") show({ action, entry: item });
            }} items={hasActions && <>
              {item.kind === "file" && <MenuItem id="download" href={materialFilePath(choirId, item.id)} download={item.name}><Download aria-hidden="true" />{t("attachmentListDownload")}</MenuItem>}
              {canRename(item) && item.kind !== "score" && <MenuItem id="edit"><Pencil aria-hidden="true" />{t(item.kind === "text" || item.kind === "link" ? "materials.edit" : "rename")}</MenuItem>}
              {canMove(item) && <MenuItem id="move"><Folder aria-hidden="true" />{t("materials.move")}</MenuItem>}
              {canDelete && <MenuItem id="remove">{item.kind === "score"
                ? <><CircleMinus aria-hidden="true" />{removeLabel}</>
                : <><Trash2 aria-hidden="true" />{reader("delete")}</>}</MenuItem>}
            </>}>
              {openMenu => actions ? <>{actions.link}{actions.controls}</>
                : item.kind === "folder" ? <FileOpenLink className="file-row__open" onClick={onFolderOpen} to={materialsPath(choirId, item.id)} onLongPress={openMenu}>{content}</FileOpenLink>
                : score ? <Link className="file-row__open" to={readerHref({ choirId, scoreId: score.id, experience: false })}>{content}</Link>
                : linkUrl ? <a ref={item.id === eventLinkId ? eventLink : undefined} data-event-target={item.id === eventLinkId || undefined}
                    className="file-row__open" aria-label={`${name} ${detail}`} href={linkUrl} target="_blank" rel="noopener noreferrer">{content}</a>
                : item.kind === "score" ? <div className="file-row__open">{content}</div>
                : isMaterialPdf(item) ? <FileOpenButton className="file-row__open material-open" onLongPress={openMenu} onClick={() => show({ action: "view", entry: item })}>{content}</FileOpenButton>
                : <button type="button" className="file-row__open material-open" onClick={() => show({ action: "view", entry: item })}>{content}</button>}
            </FileRowMenu>
            {ordering && <div className="material-reorder">
              <Button className="file-menu-button material-order-button" aria-label={t("materials.moveUp", { name })} isDisabled={busy || !index} onPress={() => move(index, -1)}><ArrowUp size={17} aria-hidden="true" /></Button>
              <Button className="file-menu-button material-order-button" aria-label={t("materials.moveDown", { name })} isDisabled={busy || index === items.length - 1} onPress={() => move(index, 1)}><ArrowDown size={17} aria-hidden="true" /></Button>
            </div>}
          </>;
          return actions ? <li className="score-file-group" key={item.id}>
            <div className="file-row material-row">{row}</div>
            {actions.rows}
          </li> : <li className="file-row material-row" key={item.id}>{row}</li>;
        })}
      </ul> : <p className="library-empty-state">{t(query ? "materials.noMatch" : setlist ? "materials.emptySetlist" : "materials.empty")}</p>)}
    </main>
    {!reordering && (upload || arrange) && available && directory && <FloatingAddButton className="upload-fab"
      label={t(setlist ? "materials.addMusic" : "materials.new")} disabled={busy}
      onPress={() => show(setlist ? { action: "add", kind: "score" } : upload ? { action: "choose" } : { action: "add", kind: "folder", isSetlist: true })} />}
    {task?.action === "move" && directory && <Suspense fallback={<LibraryTaskLoading title={t("materials.move")} onClose={() => show(null)} />}>
      <MoveDialog userId={userId} choirId={choirId} source={directory} entries={task.entries}
        allowed={available && task.entries.every(canMove)}
        onClose={() => show(task.batch ? { action: "select", ids: task.entries.map(entry => entry.id) } : null)}
        onMoved={target => {
          reading.current?.abort();
          for (const [id, saved] of directories) directories.set(id, relocateDirectory(saved, task.entries, target.ancestors));
          directories.set(target.ancestors.at(-1)?.id, relocateDirectory(target, task.entries, target.ancestors));
          setDirectory(relocateDirectory(directory, task.entries, target.ancestors));
          show(null);
          retryDirectory();
        }} />
    </Suspense>}
    {selecting && <LibraryTaskDialog size="tall" title={selecting.length ? t("materials.selectedScores", { count: selecting.length }) : setlist ? removeLabel : t("materials.select")}
      headerActions={!setlist && selectable.length > 1 && <label className="material-select-all">
        <input type="checkbox" disabled={busy} checked={selecting.length === selectable.length}
          onChange={event => show({ action: "select", ids: event.target.checked ? selectable.map(item => item.id) : [] })} />
        {t("localStorageSelectAll")}
      </label>} busy={busy} onClose={() => show(null)}>
      <div className="material-form material-score-picker">
        {(setlist || referencesOnly) && <p>{t("materials.referenceHint")}</p>}
        <div className="material-score-list">
          {selectable.map(item => <label key={item.id}>
            <input type="checkbox" checked={selecting.includes(item.id)} disabled={busy}
              onChange={event => show({ action: "select", ids: event.target.checked
                ? [...selecting, item.id] : selecting.filter(id => id !== item.id) })} />
            <span>{setlist && `${items.indexOf(item) + 1}. `}{displayName(item, scoresById)}</span>
            {!setlist && <small>{item.isSetlist ? t("materials.setlist") : t(`materials.kind.${item.kind}`)}</small>}
          </label>)}
        </div>
        {(message || staleSelection) && <p role="alert">{errors?.status === 403 ? t("apiCurrentlyThereNoOperation") : message || t("materials.conflict")}</p>}
        <div className="material-actions">
          <Button className="secondary-button" isDisabled={busy} onPress={() => show(null)}>{t("cancel")}</Button>
          {canDelete && !setlist && !referencesOnly && <Button className="secondary-button material-delete"
            isDisabled={selectionDisabled}
            onPress={() => show({ action: "deleteBatch", entries: selected })}>{reader("delete")}</Button>}
          {canDelete && (setlist || referencesOnly) && <Button className={setlist ? "primary-button" : "secondary-button"}
            isDisabled={selectionDisabled || !referencesOnly}
            onPress={() => void removeReferences(selecting)}>
            {t("materials.removeSelected", { count: selecting.length })}
          </Button>}
          {selectable.some(canMove) && selected.every(canMove) && <Button className="primary-button"
            isDisabled={selectionDisabled}
            onPress={() => show({ action: "move", entries: selected, batch: true })}>{t("materials.move")}</Button>}
        </div>
      </div>
    </LibraryTaskDialog>}
    {task?.action === "choose" && upload && <LibraryTaskDialog title={t("materials.new")} onClose={() => show(null)}>
      <div className="material-create-options">{kindOptions.map(({ kind, Icon }) => <Button key={kind} className="material-create-option" aria-label={t(`materials.add.${kind}`)} onPress={() => show(kind === "setlist" ? { action: "add", kind: "folder", isSetlist: true } : { action: "add", kind })}>
        <span className="file-type-icon" aria-hidden="true"><Icon size={19} /></span>
        <span>{t(`materials.add.${kind}`)}
          {kind === "setlist" && <small>{t("materials.setlistHint")}</small>}
          {kind === "folder" && <small>{t("materials.folderHint")}</small>}</span>
        <ChevronRight size={16} aria-hidden="true" />
      </Button>)}</div>
    </LibraryTaskDialog>}
    {task?.action === "add" && task.kind === "score" && <MaterialScorePicker setlist={setlist} scores={scores} items={items}
      folderId={folderId} busy={busy} writable={canAdd && available && !!directory}
      error={errors?.status === 403 ? t("apiCurrentlyThereNoOperation") :
        errors?.code === "material_scores_incomplete" ? t("materials.incompleteScores") : message} onSave={mutate} onClose={() => show(null)} />}
    {task?.action === "add" && task.kind !== "score" && <MaterialEditor reconnect={reconnect} setlist={task.isSetlist} kind={task.kind} folderId={folderId} busy={busy}
      writable={upload || (arrange && !!task.isSetlist)} error={message} onSave={mutate} onClose={() => show(null)} />}
    {task?.action === "edit" && <MaterialEditor reconnect={reconnect} kind={task.entry.kind} edit={task.entry} folderId={folderId}
      busy={busy} writable={canRename(task.entry)} error={message} onSave={mutate} onReload={editConflict ? reloadEdit : undefined}
      onClose={() => {
        if (editConflict) setAttempt(value => value + 1);
        show(null);
      }} />}
    {task?.action === "offline" && directory && folderId && <SetlistOfflineDialog userId={userId} choirId={choirId} folderId={folderId}
      refreshScores={sharedDriveLibrary(driveCacheOwnerKey(userId, choirId), choirId, sessionId).refreshPersistedScores}
      refreshDirectory={refreshDirectory} items={items} scores={scoresById} writable={writable} onClose={() => show(null)} />}
    {task?.action === "remove" && task.entry.isSetlist && <DeleteSetlistDialog userId={userId} choirId={choirId} entry={task.entry}
      busy={busy} writable={trash} error={message} onClose={() => show(null)} onSave={mutate} />}
    {(task?.action === "deleteBatch" || (task?.action === "remove" && task.entry.kind === "folder" && !task.entry.isSetlist)) &&
      <DeleteFolderDialog userId={userId} choirId={choirId} batch={task.action === "deleteBatch"}
        entries={task.action === "deleteBatch" ? task.entries : [task.entry]} scores={scoresById}
        busy={busy} writable={trash && !!directory && available}
        error={issue && t(errors?.status === 403 ? "apiCurrentlyThereNoOperation" : errors?.status === 409 ? "materials.conflict" : "materials.removalUnknown")}
        onClose={() => show(task.action === "deleteBatch" && !issue ? { action: "select", ids: task.entries.map(item => item.id) } : null)}
        onSave={mutate} />}
    {task?.action === "remove" && task.entry.kind !== "folder" && <LibraryTaskDialog title={task.entry.kind === "score" ? removeLabel : reader("delete")} busy={busy} onClose={() => show(null)}>
      <p>{t(task.entry.kind === "score" ? "materials.deleteReference" : "materials.deleteEntry", { name: displayName(task.entry, scoresById) })}</p>
      {message && <p role="alert">{message}</p>}
      <div className="material-actions">
        <Button className="secondary-button" isDisabled={busy} onPress={() => show(null)}>{t("cancel")}</Button>
        <Button className={task.entry.kind === "score" ? "primary-button" : "primary-button destructive-button"} isDisabled={busy || !canDelete || !available || !directory}
          onPress={() => task.entry.kind === "score" ? void removeReferences([task.entry.id]) : void mutate({ suffix: `/${task.entry.id}`, method: "DELETE" })}>
          {task.entry.kind === "score" ? removeLabel : reader("delete")}
        </Button>
      </div>
    </LibraryTaskDialog>}
    {task?.action === "view" && (task.entry.kind === "file"
      ? <MaterialFileDialog key={`${task.entry.id}:${task.entry.updatedAt}`} entry={task.entry} choirId={choirId} userId={userId} online={writable}
        sessionId={sessionId} directoryReady={Boolean(directory)} onDenied={denyPreview} path={materialFilePath(choirId, task.entry.id)} onClose={() => show(null)} />
      : <LibraryTaskDialog title={task.entry.name} onClose={() => show(null)}>
        {task.entry.text !== null ? <p className="material-text">{task.entry.text}</p> : <>
          <p role="status">{t(loadIssue === null ? "materials.loading" : "materials.loadFailed")}</p>
          {writable && <Button className="secondary-button" onPress={retryDirectory}>{t("retry")}</Button>}
        </>}
      </LibraryTaskDialog>)}
    {task?.action === "export" && currentFolder && <Suspense fallback={<LibraryTaskLoading title={t("materials.export")} onClose={() => show(null)} />}>
      <FolderExportDialog setlist={setlist} choirId={choirId} online={writable} name={currentFolder.name} entries={pdfs}
        scores={scoresById} userId={userId} onClose={() => show(null)} />
    </Suspense>}
  </>;
}

function displayName(entry: MaterialEntry, scores: Map<string, ScoreSummary>) {
  const score = entry.scoreId ? scores.get(entry.scoreId) : undefined;
  return entry.kind === "score" ? scoreDisplayName(score?.fileName ?? entry.name) : entry.name;
}

function MaterialIcon({ entry }: { entry: MaterialEntry }) {
  const category = materialCategory(entry);
  if (category === "pdf") return <PdfFileIcon />;
  const Icon = entry.isSetlist ? ListMusic : category === "folder" ? Folder : category === "link" ? Link2 : category === "text" ? FileText :
    category === "image" ? Image : category === "audio" ? FileAudio : File;
  const style = entry.kind === "folder" ? "file-type-icon--folder"
    : entry.kind === "file" || entry.kind === "text" ? "file-type-icon--document" : "";
  return <span className={style ? `file-type-icon ${style}` : "file-type-icon"} aria-hidden="true"><Icon size={19} /></span>;
}
