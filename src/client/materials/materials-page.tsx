import {
  ArrowDown, ArrowUp, ChevronRight, File, FileAudio, FileStack, FileText, Folder, FolderPlus, Image, Link2, ListOrdered, MoreHorizontal, Upload,
} from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Button, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { Link, useParams } from "react-router-dom";
import { useMessages } from "../../i18n";
import { isMaterialPdf, type MaterialDirectory, type MaterialEntry } from "../../shared/drive-materials";
import type { DriveCapabilities } from "../../shared/drive-permissions";
import { scoreDisplayName } from "../../shared/score-display-name";
import type { ScoreSummary } from "../../shared/scores";
import { useApplicationIdentity } from "../auth/application-identity";
import { FloatingAddButton } from "../components/floating-add-button";
import { LoadingStatus } from "../components/loading-status";
import { Menu } from "../navigation/overlays";
import { useReturnState } from "../navigation/navigation-context";
import { useNetworkStatus } from "../platform/use-network-status";
import { readerHref } from "../reader/reader-entry";
import { DriveHeader } from "../score-library/drive-header";
import { driveCacheOwnerKey } from "../score-library/drive-library-cache";
import { DrivePage } from "../score-library/drive-page";
import { formatBytes } from "../score-library/library-format";
import { LibraryTaskDialog, LibraryTaskLoading } from "../score-library/library-task-dialog";
import { useDriveLibraryResource } from "../score-library/use-drive-library";
import { holdUpdate } from "../updates/update-safety";
import { MaterialEditor, type MaterialKind } from "./material-editor";
import { MaterialFileDialog } from "./material-file-dialog";
import { materialFileFormat } from "./material-file-format";
import { loadMaterials, materialFilePath, MaterialRequestError, materialsPath, requestMaterial } from "./materials-api";
import "./materials.css";

const FolderExportDialog = lazy(() => import("./folder-export-dialog"));
const kindOptions = [
  { kind: "file", Icon: Upload },
  { kind: "folder", Icon: FolderPlus },
  { kind: "text", Icon: FileText },
  { kind: "link", Icon: Link2 },
  { kind: "score", Icon: FileStack },
] as const;
type Task = { action: "choose" | "export" } | { action: "add"; kind: MaterialKind } |
  { action: "edit" | "remove" | "view"; entry: MaterialEntry };

export default function MaterialsPage() {
  const { choirId = "", folderId } = useParams();
  const identity = useApplicationIdentity();
  const online = useNetworkStatus();
  const { localUserId, authenticatedUserId, authenticatedSessionId, restoring, onlineState } = identity;
  const { snapshot: { access } } = useDriveLibraryResource(
    driveCacheOwnerKey(localUserId, choirId), choirId, Boolean(authenticatedUserId),
    !restoring && (Boolean(localUserId) || onlineState !== "checking"), authenticatedSessionId,
  );
  const t = useMessages("library");
  const opened = access.kind === "opened" ? access : null;
  const choirName = opened?.choir.name ?? t("drive");
  const loading = restoring || access.kind === "loading";
  if (online && authenticatedUserId && opened?.isMember && !opened.local) {
    return <MaterialsView key={JSON.stringify([choirId, folderId, authenticatedUserId, authenticatedSessionId])}
      choirId={choirId} folderId={folderId} choirName={choirName} userId={authenticatedUserId}
      capabilities={opened.result.permissions.capabilities} scores={opened.result.scores} />;
  }
  return <DrivePage choirId={choirId} header={<DriveHeader choirId={choirId} choirName={choirName}
    userId={localUserId ?? undefined} loading localOnly={!online} search="" onSearch={() => {}} showMaterials section="materials" />}>
    <main className="page-shell file-library">
      {loading && online ? <LoadingStatus>{t("materials.loading")}</LoadingStatus> :
        <p role="status">{t(online ? "materials.membersOnly" : "materials.onlineOnly")}</p>}
    </main>
  </DrivePage>;
}

function MaterialsView({ choirId, folderId, choirName, userId, capabilities, scores }: {
  choirId: string; folderId?: string; choirName: string; userId: string; capabilities: DriveCapabilities; scores: ScoreSummary[];
}) {
  const t = useMessages("library");
  const reader = useMessages("reader");
  const [directory, setDirectory] = useState<MaterialDirectory>();
  const [loadIssue, setLoadIssue] = useState<number | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [issue, setIssue] = useState<MaterialRequestError | Error | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [reordering, setReordering] = useState(false);
  const [search, setSearch] = useReturnState(`materials-search:${userId}`, "");
  const operation = useRef<AbortController | null>(null);
  const folderControl = useRef<HTMLButtonElement>(null);
  const restoreFolderFocus = useRef(false);
  const canAdd = capabilities.operations.operations.includes("uploadFiles");
  const canEdit = capabilities.operations.operations.includes("modifyFiles");
  const canDelete = capabilities.operations.operations.includes("trashFiles");
  const base = `/api${materialsPath(choirId)}`;
  const scoresById = new Map(scores.map(score => [score.id, score]));
  const query = search.trim().toLocaleLowerCase();
  const items = directory?.items ?? [];
  const pdfs = items.filter(isMaterialPdf);
  const canReorder = !query && canEdit && items.length > 1;
  const errors = issue instanceof MaterialRequestError ? issue : null;
  const message = issue && t(errors?.code === "material_conflict" ? "materials.conflict" :
    errors?.code === "choir_storage_quota_exceeded" || errors?.code === "platform_storage_limit_reached" ? "materials.quota" : "materials.saveFailed");

  useEffect(() => {
    const controller = new AbortController();
    void loadMaterials(choirId, folderId, controller.signal).then(result => {
      if (!controller.signal.aborted) { setDirectory(result); setLoadIssue(null); }
    }).catch(error => {
      if (controller.signal.aborted) return;
      setLoadIssue(error instanceof MaterialRequestError ? error.status : 0);
      if (error instanceof MaterialRequestError && [403, 404].includes(error.status)) {
        setDirectory(undefined);
        setTask(null);
      }
    });
    return () => controller.abort();
  }, [choirId, folderId, attempt]);
  useEffect(() => () => operation.current?.abort(), []);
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
    setIssue(null);
    setTask(next);
  }

  async function mutate(suffix: string, method: string, body?: BodyInit, onSaved?: () => void) {
    if (operation.current) return;
    const controller = operation.current = new AbortController();
    const release = holdUpdate();
    setBusy(true);
    setIssue(null);
    try {
      await requestMaterial(base + suffix, {
        method, body, signal: controller.signal,
        headers: { "X-Same-Page-Owner-User-Id": userId, ...(typeof body === "string" ? { "Content-Type": "application/json" } : {}) },
      });
      if (controller.signal.aborted) return;
      onSaved?.();
      setTask(null);
      setAttempt(value => value + 1);
    } catch (error) {
      if (controller.signal.aborted) return;
      setIssue(error instanceof Error ? error : new Error());
      if (error instanceof MaterialRequestError && [403, 409].includes(error.status)) setAttempt(value => value + 1);
    } finally {
      operation.current = null;
      release();
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function changeReordering(active: boolean) {
    restoreFolderFocus.current = true;
    setReordering(active);
  }

  function move(index: number, delta: number) {
    const destination = index + delta;
    if (destination < 0 || destination >= items.length) return;
    const ordered = [...items];
    [ordered[index], ordered[destination]] = [ordered[destination], ordered[index]];
    void mutate("/order", "PUT", JSON.stringify({
      parentId: folderId ?? null, previous: items.map(item => item.id), order: ordered.map(item => item.id),
    }), () => setDirectory(current => current && { ...current, items: ordered }));
  }

  const currentFolder = directory?.ancestors.at(-1);
  const shownItems = items.filter(item => displayName(item, scoresById).toLocaleLowerCase().includes(query));
  const available = loadIssue !== 403 && loadIssue !== 404;
  return <DrivePage choirId={choirId} header={<DriveHeader choirId={choirId} choirName={choirName} userId={userId}
    search={search} onSearch={setSearch} showMaterials section="materials" />}>
    <main className="page-shell file-library materials-library">
      {folderId && <div className="material-folder-header">
        <nav className="material-breadcrumbs" aria-label={t("materials.path")}>
          <Link to={materialsPath(choirId)}>{t("materials.title")}</Link>
          {directory?.ancestors.map(({ id, name }) => <span key={id}>
            <ChevronRight size={14} aria-hidden="true" />
            {id === folderId ? <strong aria-current="page">{name}</strong> : <Link to={materialsPath(choirId, id)}>{name}</Link>}
          </span>)}
        </nav>
        {currentFolder && (reordering
          ? <Button ref={folderControl} className="material-folder-done" isDisabled={busy} onPress={() => changeReordering(false)}>{reader("done")}</Button>
          : (canReorder || pdfs.length > 0) && <MenuTrigger>
            <Button ref={folderControl} className="file-menu-button material-folder-menu-trigger" aria-label={t("materials.folderActions")} isDisabled={busy}>
              <MoreHorizontal size={20} aria-hidden="true" />
            </Button>
            <Popover className="file-menu-popover material-folder-menu" placement="bottom end">
              <Menu aria-label={t("materials.folderActions")} onAction={action => {
                if (action === "order") changeReordering(true);
                if (action === "export") show({ action: "export" });
              }}>
                {canReorder && <MenuItem id="order"><ListOrdered size={17} aria-hidden="true" />{t("materials.order")}</MenuItem>}
                {pdfs.length > 0 && <MenuItem id="export"><FileStack size={17} aria-hidden="true" />{t("materials.export")}</MenuItem>}
              </Menu>
            </Popover>
          </MenuTrigger>)}
      </div>}
      {!directory && loadIssue === null && <LoadingStatus>{t("materials.loading")}</LoadingStatus>}
      {loadIssue !== null && <div role="alert" className="material-load-error">
        <p>{t(loadIssue === 403 ? "materials.membersOnly" : loadIssue === 404 ? "materials.folderMissing" : "materials.loadFailed")}</p>
        {available && <Button className="secondary-button" onPress={() => setAttempt(value => value + 1)}>{t("retry")}</Button>}
      </div>}
      {!task && message && <p role="alert">{message}</p>}
      {directory && (shownItems.length ? <ul className="file-list library-workspace material-list" aria-label={t("materials.title")}>
        {shownItems.map(item => {
          const name = displayName(item, scoresById);
          const score = item.scoreId ? scoresById.get(item.scoreId) : undefined;
          const index = items.indexOf(item);
          const linkUrl = item.kind === "link" ? item.url : null;
          const detail = item.kind === "score" && !score ? t("materials.scoreMissing")
            : item.kind === "file" ? formatBytes(item.sizeBytes) : t(`materials.kind.${item.kind}`);
          const content = <><MaterialIcon entry={item} /><span className="file-row__info">
            <span className="file-row__name">{name}</span>
            <small className="file-row__size" data-link-kind={linkUrl ? detail : undefined}>
              {linkUrl ? <span className="material-link-url">{linkUrl}</span> : detail}
            </small>
          </span></>;
          return <li className="file-row material-row" key={item.id}>
            {item.kind === "folder" ? <Link className="file-row__open" to={materialsPath(choirId, item.id)}>{content}</Link>
            : score ? <Link className="file-row__open" to={readerHref({ choirId, scoreId: score.id, experience: false })}>{content}</Link>
            : linkUrl ? <a className="file-row__open" aria-label={`${name} ${detail}`} href={linkUrl} target="_blank" rel="noopener noreferrer">{content}</a>
            : item.kind === "score" ? <div className="file-row__open">{content}</div>
            : <button type="button" className="file-row__open material-open" onClick={() => show({ action: "view", entry: item })}>{content}</button>}
            {reordering && canReorder ? <div className="material-reorder">
              <Button className="file-menu-button material-order-button" aria-label={t("materials.moveUp", { name })} isDisabled={busy || !index} onPress={() => move(index, -1)}><ArrowUp size={17} aria-hidden="true" /></Button>
              <Button className="file-menu-button material-order-button" aria-label={t("materials.moveDown", { name })} isDisabled={busy || index === items.length - 1} onPress={() => move(index, 1)}><ArrowDown size={17} aria-hidden="true" /></Button>
            </div> : (item.kind === "file" || canEdit && item.kind !== "score" || canDelete) && <MenuTrigger>
              <Button className="file-menu-button" aria-label={t("materials.actions", { name })} isDisabled={busy}>···</Button>
              <Popover className="file-menu-popover"><Menu aria-label={t("materials.actions", { name })} onAction={action => {
                if (action === "edit" || action === "remove") show({ action, entry: item });
              }}>
                {item.kind === "file" && <MenuItem id="download" href={materialFilePath(choirId, item.id)} download={item.name}>{t("attachmentListDownload")}</MenuItem>}
                {canEdit && item.kind !== "score" && <MenuItem id="edit">{t(item.kind === "text" || item.kind === "link" ? "materials.edit" : "rename")}</MenuItem>}
                {canDelete && <MenuItem id="remove">{reader("delete")}</MenuItem>}
              </Menu></Popover>
            </MenuTrigger>}
          </li>;
        })}
      </ul> : <p className="library-empty-state">{t(query ? "materials.noMatch" : "materials.empty")}</p>)}
    </main>
    {canAdd && available && directory && <FloatingAddButton className="upload-fab" label={t("materials.new")} disabled={busy} onPress={() => show({ action: "choose" })} />}
    {task?.action === "choose" && <LibraryTaskDialog title={t("materials.new")} onClose={() => show(null)}>
      <div className="material-create-options">{kindOptions.map(({ kind, Icon }) => <Button key={kind} className="material-create-option" onPress={() => show({ action: "add", kind })}>
        <span className="material-icon" aria-hidden="true"><Icon size={19} /></span>
        <span>{t(`materials.add.${kind}`)}</span>
        <ChevronRight size={16} aria-hidden="true" />
      </Button>)}</div>
    </LibraryTaskDialog>}
    {task?.action === "add" && <MaterialEditor kind={task.kind} folderId={folderId} scores={scores} busy={busy}
      error={message} onSave={mutate} onClose={() => show(null)} />}
    {task?.action === "edit" && <MaterialEditor kind={task.entry.kind} edit={task.entry} folderId={folderId} scores={scores}
      busy={busy} error={message} onSave={mutate} onClose={() => show(null)} />}
    {task?.action === "remove" && <LibraryTaskDialog title={reader("delete")} busy={busy} onClose={() => show(null)}>
      <p>{t(task.entry.kind === "folder" ? "materials.deleteFolder" : task.entry.kind === "score" ? "materials.deleteReference" : "materials.deleteEntry", { name: displayName(task.entry, scoresById) })}</p>
      {message && <p role="alert">{message}</p>}
      <div className="material-actions">
        <Button className="secondary-button" isDisabled={busy} onPress={() => show(null)}>{t("cancel")}</Button>
        <Button className="primary-button" isDisabled={busy} onPress={() => void mutate(`/${task.entry.id}`, "DELETE")}>{reader("delete")}</Button>
      </div>
    </LibraryTaskDialog>}
    {task?.action === "view" && (task.entry.kind === "file"
      ? <MaterialFileDialog key={task.entry.id} entry={task.entry} path={materialFilePath(choirId, task.entry.id)} onClose={() => show(null)} />
      : <LibraryTaskDialog title={task.entry.name} onClose={() => show(null)}><p className="material-text">{task.entry.text}</p></LibraryTaskDialog>)}
    {task?.action === "export" && currentFolder && <Suspense fallback={<LibraryTaskLoading title={t("materials.export")} onClose={() => show(null)} />}>
      <FolderExportDialog choirId={choirId} folderId={currentFolder.id} name={currentFolder.name} entries={pdfs}
        scores={scoresById} userId={userId} onClose={() => show(null)} />
    </Suspense>}
  </DrivePage>;
}

function displayName(entry: MaterialEntry, scores: Map<string, ScoreSummary>) {
  const score = entry.scoreId ? scores.get(entry.scoreId) : undefined;
  return entry.kind === "score" ? scoreDisplayName(score?.fileName ?? entry.name) : entry.name;
}

function MaterialIcon({ entry }: { entry: MaterialEntry }) {
  if (isMaterialPdf(entry)) return <span className="pdf-file-icon" aria-hidden="true">PDF</span>;
  const format = entry.kind === "file" ? materialFileFormat(entry.name)?.kind : undefined;
  const isImage = format === "image" || (entry.kind === "file" && /\.(heic|svg)$/i.test(entry.name));
  const Icon = entry.kind === "folder" ? Folder : entry.kind === "link" ? Link2 :
    entry.kind === "text" || format === "text" || format === "markdown" ? FileText : isImage ? Image : format === "audio" ? FileAudio : File;
  return <span className={`material-icon material-icon--${entry.kind}`} aria-hidden="true"><Icon size={19} /></span>;
}
