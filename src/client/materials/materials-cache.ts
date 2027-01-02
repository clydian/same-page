import { z } from "zod";
import { applyOrder } from "./material-order";
import { announcementKeys } from "../platform/membership-epoch";
import { rememberDriveAccessRevoked } from "../score-library/local-drive-directory";
import { materialDirectorySchema, type MaterialDirectory, type MaterialEntry } from "../../shared/drive-materials";
import { networkFailure } from "../../shared/read-transport";
import { readAvailableOfflineSession } from "../auth/offline-session";
import { offlineFileFenceKeys } from "../offline/offline-file-fence";
import { localDatabase } from "../platform/local-database";
import { authenticatedLocalOwnerKey, captureLocalWorkspaceSession, createLocalWorkspace, withLocalWorkspaceTransaction } from "../platform/local-workspace";
import { clearDriveMaterialCache, deleteMaterialFilesById, materialDirectories, materialDirectoryKey, materialFenceKey, materialFileKey, materialFileRecords, materialStorageId, readMaterialCatalog, writeMaterialCatalog } from "../platform/material-files";
import { captureNavigationIdentity } from "../settings/navigation-events";
import { loadMaterials, materialFilePath, MaterialRequestError, materialOwnerHeader, readMaterialContent, requestMaterial } from "./materials-api";

const maxCachedBytes = 100 * 1024 * 1024;
const revision = (entry: MaterialEntry) => JSON.stringify([entry.updatedAt, entry.sizeBytes]);

// Local pointers are separate from the server listing and expire on its next refresh.
const cachedDirectorySchema = materialDirectorySchema.extend({ setlistPaths: z.array(z.uuid()).optional() });

function parseDirectory(value?: string) {
  try { return value ? cachedDirectorySchema.parse(JSON.parse(value)) : undefined; }
  catch { return undefined; }
}

async function captureAccess(userId: string, choirId: string, signal: AbortSignal, id?: string) {
  const owner = authenticatedLocalOwnerKey(userId);
  const current = captureNavigationIdentity();
  const workspace = await captureLocalWorkspaceSession(createLocalWorkspace(owner, choirId, id ? materialStorageId(id) : "materials"));
  const fence = materialFenceKey(owner, choirId);
  const fenceKeys = [fence, announcementKeys(owner, choirId).epoch, ...(id ? offlineFileFenceKeys(workspace) : [])];
  const fences = async () => (await localDatabase.system.bulkGet(fenceKeys)).map(row => row?.value);
  const started = await withLocalWorkspaceTransaction(workspace, "r", [], fences);
  const verify = async (checkNavigation = true) => {
    signal.throwIfAborted();
    if ((checkNavigation && !current()) || (await fences()).some((value, index) => value !== started[index])) throw new Error("material_access_changed");
  };
  return {
    owner,
    revoke: () => rememberDriveAccessRevoked(workspace, undefined, started[1] ?? ""),
    save: (apply: () => Promise<void>) => withLocalWorkspaceTransaction(workspace, "rw", [], async () => {
      await verify();
      await apply();
      await verify();
    }).catch(() => {}),
    read: <T>(read: (sessionId: string) => Promise<T>) => withLocalWorkspaceTransaction(workspace, "r", [localDatabase.driveDirectories], async () => {
      await verify(false);
      const directory = await localDatabase.driveDirectories.get(JSON.stringify([owner, choirId]));
      const session = await readAvailableOfflineSession(userId);
      if (!directory?.membership || directory.accessRevoked || !session) return null;
      const result = await read(session.sessionId);
      await verify(false);
      return result;
    }),
    invalidate: (item?: { id: string; parentId?: string | null }, ids = new Set(item ? [item.id] : [])) => withLocalWorkspaceTransaction(workspace, "rw", [], async () => {
      signal.throwIfAborted();
      if ((await localDatabase.system.get(fence))?.value !== started[0]) return;
      if (!item) return clearDriveMaterialCache(owner, choirId);
      const parentKey = materialDirectoryKey(owner, choirId, item.parentId);
      const parent = parseDirectory((await localDatabase.system.get(parentKey))?.value);
      if (parent) {
        const items = parent.items.filter(entry => !ids.has(entry.id));
        await localDatabase.system.put({ key: parentKey, value: JSON.stringify({ ...parent, items }) });
      }
      await forgetMaterialEntries(owner, choirId, ids);
      await localDatabase.system.put({ key: fence, value: crypto.randomUUID() });
    }),
  };
}

async function forgetMaterialEntries(
  owner: string, choirId: string, removedIds: ReadonlySet<string>, revisedIds: readonly string[] = [],
) {
  const fileIds = new Set([...removedIds, ...revisedIds]);
  if (removedIds.size > 0) {
    const removedDirectoryKeys = new Set(Array.from(removedIds, id => materialDirectoryKey(owner, choirId, id)));
    const directoryKeys: string[] = [];
    for (const { key, value } of await materialDirectories(owner, choirId).toArray()) {
      const directory = parseDirectory(value);
      if (!removedDirectoryKeys.has(key) && !directory?.ancestors.some(folder => removedIds.has(folder.id))) continue;
      directoryKeys.push(key);
      for (const item of directory?.items ?? []) {
        if (item.kind === "file") fileIds.add(item.id);
      }
    }
    await localDatabase.system.bulkDelete(directoryKeys);
  }
  await deleteMaterialFilesById(owner, choirId, fileIds);
}

export async function forgetRemovedMaterial(userId: string, choirId: string, entry: MaterialEntry, signal: AbortSignal, ids?: Set<string>) {
  const cache = await captureAccess(userId, choirId, signal);
  await cache.invalidate(entry, ids);
}

// A receipt can update a complete directory, never manufacture a partial one.
export function applyMaterialReceipt(directory: MaterialDirectory, entry: MaterialEntry, created: boolean) {
  if ((directory.ancestors.at(-1)?.id ?? null) !== entry.parentId) return directory;
  const previous = directory.items.find(item => item.id === entry.id);
  if (!previous) return created ? { ...directory, items: [...directory.items, entry] } : directory;
  if (previous.kind !== entry.kind || previous.updatedAt >= entry.updatedAt) return directory;
  return { ...directory, items: directory.items.map(item => item.id === entry.id ? entry : item) };
}

// Score references are append-only here. Preserve existing rows and their order on replay.
export function appendScoreReceipts(directory: MaterialDirectory, entries: MaterialEntry[]) {
  const parentId = directory.ancestors.at(-1)?.id ?? null;
  const ids = new Set(directory.items.map(item => item.id));
  const added = entries.filter(entry => entry.parentId === parentId && !ids.has(entry.id));
  return added.length ? { ...directory, items: [...directory.items, ...added] } : directory;
}

export function renameMaterialAncestor(directory: MaterialDirectory, folder: MaterialEntry) {
  if (!directory.ancestors.some(item => item.id === folder.id && item.name !== folder.name)) return directory;
  const ancestors = directory.ancestors.map(item => item.id === folder.id ? { ...item, name: folder.name } : item);
  return { ...directory, ancestors };
}

export function relocateDirectory(directory: MaterialDirectory, entries: MaterialEntry[], path: MaterialDirectory["ancestors"]) {
  const ids = new Set(entries.map(entry => entry.id));
  const parentId = directory.ancestors.at(-1)?.id ?? null;
  const destination = path.at(-1)?.id ?? null;
  const index = directory.ancestors.findIndex(folder => ids.has(folder.id));
  if (index >= 0) return { ...directory, ancestors: [...path, ...directory.ancestors.slice(index)] };
  const items = directory.items.filter(item => !ids.has(item.id));
  if (parentId === destination) {
    return { ...directory, items: [...items, ...entries.map(entry => ({ ...entry, parentId }))] };
  }
  return items.length === directory.items.length ? directory : { ...directory, items };
}

// A fresh breadcrumb proves each folder's parent, even on a device that
// missed the move. Drop stale edges before refreshing the old parent can
// mistake them for deletions. Never invent an editable entry from a path.
export function reconcileMaterialPath(saved: MaterialDirectory, path: MaterialDirectory["ancestors"]) {
  const items = saved.items.filter(item => {
    const index = path.findIndex(folder => folder.id === item.id);
    return index < 0 || item.parentId === (path[index - 1]?.id ?? null);
  });
  const { ancestors } = saved;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const index = path.findIndex(folder => folder.id === ancestors[i].id);
    if (index < 0) continue;
    if (index !== i || path.slice(0, index).some((folder, j) => folder.id !== ancestors[j].id)) {
      return { ...saved, items, ancestors: [...path.slice(0, index + 1), ...ancestors.slice(i + 1)] };
    }
    break;
  }
  return items.length === saved.items.length ? saved : { ...saved, items };
}

export async function captureMaterialMove(userId: string, choirId: string, signal: AbortSignal) {
  const cache = await captureAccess(userId, choirId, signal);
  return (entries: MaterialEntry[], target: MaterialDirectory) => cache.save(async () => {
    const path = target.ancestors;
    const key = materialDirectoryKey(cache.owner, choirId, path.at(-1)?.id);
    const paths: MaterialDirectory["ancestors"][] = [];
    let destination = target;
    for (const row of await materialDirectories(cache.owner, choirId).toArray()) {
      const saved = parseDirectory(row.value);
      if (!saved) continue;
      // Preserve other local receipts and offline path hints written during selection.
      if (row.key === key) {
        destination = { ...saved, ancestors: path };
        continue;
      }
      const next = relocateDirectory(saved, entries, path);
      if (next === saved) continue;
      await localDatabase.system.put({ key: row.key, value: JSON.stringify(next) });
      if (next.ancestors !== saved.ancestors) paths.push(next.ancestors);
    }
    await localDatabase.system.put({ key, value: JSON.stringify(relocateDirectory(destination, entries, path)) });
    for (const ancestors of paths) await rememberSetlistPath(cache.owner, choirId, ancestors);
  });
}

// Capture cleanup and ownership before issuing a write. Only patch the matching
// cached row, so neither a late receipt nor a partial list replaces newer data.
export async function captureMaterialReceipt(userId: string, choirId: string, signal: AbortSignal) {
  const cache = await captureAccess(userId, choirId, signal);
  return (receipt: MaterialEntry | MaterialEntry[], created: boolean) => cache.save(async () => {
    const entry = Array.isArray(receipt) ? receipt[0] : receipt;
    if (!entry) return;
    const key = materialDirectoryKey(cache.owner, choirId, entry.parentId);
    const directory = parseDirectory((await localDatabase.system.get(key))?.value);
    if (!directory) return;
    const next = Array.isArray(receipt) ? appendScoreReceipts(directory, receipt) : applyMaterialReceipt(directory, entry, created);
    if (next === directory) return;
    if (!created && entry.kind === "file") await deleteMaterialFilesById(cache.owner, choirId, new Set([entry.id]));
    await localDatabase.system.put({ key, value: JSON.stringify(next) });
    if (!created && entry.kind === "folder") {
      for (const row of await materialDirectories(cache.owner, choirId).toArray()) {
        const saved = parseDirectory(row.value);
        if (!saved) continue;
        const renamed = renameMaterialAncestor(saved, entry);
        if (renamed !== saved) await localDatabase.system.put({ key: row.key, value: JSON.stringify(renamed) });
      }
    }
  });
}

type MaterialCacheAccess = Awaited<ReturnType<typeof captureAccess>>;
type MaterialReadTarget = { kind: "folder"; id?: string } | { kind: "file"; id: string; parentId: string | null };

async function readWithMaterialCache<T>(
  userId: string, choirId: string, target: MaterialReadTarget, online: boolean, signal: AbortSignal,
  reader: {
    restore: (owner: string) => Promise<T>;
    load: (cache: MaterialCacheAccess | null) => Promise<T>;
  },
) {
  const cache = await captureAccess(userId, choirId, signal, target.kind === "file" ? target.id : undefined).catch(() => null);
  const restore = () => cache ? cache.read(() => reader.restore(cache.owner)).catch(() => null) : null;
  signal.throwIfAborted();
  if (!online) return restore();
  try {
    const fresh = await reader.load(cache);
    signal.throwIfAborted();
    return fresh;
  } catch (error) {
    if (cache && error instanceof MaterialRequestError && error.confirmedDenial) {
      if (error.membershipRevoked) await cache.revoke().catch(() => {});
      else if (error.status === 401 || error.status === 403) await cache.invalidate().catch(() => {});
      else if (error.status === 404 && target.id) {
        await cache.invalidate({ id: target.id, parentId: target.kind === "file" ? target.parentId : undefined }).catch(() => {});
      }
    }
    signal.throwIfAborted();
    // A slow online file check is not an offline access decision.
    if (target.kind === "file" && navigator.onLine && error instanceof DOMException && error.name === "TimeoutError") throw error;
    if (networkFailure(error)) return restore();
    throw error;
  }
}

// Only a fresh setlist can establish a path missing from a previously read
// parent. Never promote its breadcrumbs to editable directory entries.
async function rememberSetlistPath(owner: string, choirId: string, path: MaterialDirectory["ancestors"]) {
  const setlist = path.at(-1);
  if (!setlist?.isSetlist) return;
  const keys = path.map((_, i) => materialDirectoryKey(owner, choirId, path[i - 1]?.id));
  const parents = await localDatabase.system.bulkGet(keys);
  for (const [i, row] of parents.entries()) {
    const parent = parseDirectory(row?.value);
    if (!parent || parent.items.some(item => item.id === path[i].id)) continue;
    const ids = parent.setlistPaths ?? [];
    if (ids.includes(setlist.id)) continue;
    await localDatabase.system.put({ key: keys[i], value: JSON.stringify({ ...parent, setlistPaths: [...ids, setlist.id] }) });
  }
}

async function restoreDirectory(owner: string, choirId: string, folderId?: string) {
  const key = materialDirectoryKey(owner, choirId, folderId);
  const saved = parseDirectory((await localDatabase.system.get(key))?.value);
  if (saved && !saved.setlistPaths?.length) return saved;
  // Without a parent listing, even older deep links can supply breadcrumbs.
  const rows = saved?.setlistPaths
    ? await localDatabase.system.bulkGet(saved.setlistPaths.map(id => materialDirectoryKey(owner, choirId, id)))
    : await materialDirectories(owner, choirId).toArray();
  const children = new Map<string, MaterialEntry>();
  let ancestors: MaterialDirectory["ancestors"] = [];
  for (const row of rows) {
    const path = parseDirectory(row?.value)?.ancestors;
    if (!path?.at(-1)?.isSetlist) continue;
    const parent = folderId ? path.findIndex(folder => folder.id === folderId) : -1;
    if (folderId && parent < 0) continue;
    const child = path[parent + 1];
    if (!child || children.has(child.id) || saved?.items.some(item => item.id === child.id)) continue;
    ancestors = path.slice(0, parent + 1);
    children.set(child.id, {
      ...child, kind: "folder", parentId: folderId ?? null,
      text: null, scoreId: null, url: null, sizeBytes: 0, updatedAt: 0,
    });
  }
  if (!children.size) return saved;
  return { pathsOnly: true, ancestors: saved?.ancestors ?? ancestors, items: [...(saved?.items ?? []), ...children.values()] };
}

export function readMaterialDirectory(
  userId: string, choirId: string, folderId: string | undefined, online: boolean, signal: AbortSignal,
  { requireFresh = false, preview, onFresh, current }: {
    requireFresh?: boolean;
    preview?: { sessionId: string; show(directory?: MaterialDirectory): void };
    onFresh?(directory: MaterialDirectory): void;
    current?: MaterialDirectory;
  } = {},
) {
  const restore = (owner: string) => restoreDirectory(owner, choirId, folderId);
  return readWithMaterialCache(userId, choirId, { kind: "folder", id: folderId }, online, signal, {
    restore: async owner => requireFresh ? null : current ?? await restore(owner),
    load: async cache => {
      const request = loadMaterials(choirId, folderId, signal, userId);
      let waiting = true;
      let local: Promise<void> | undefined;
      if (!requireFresh && !current && cache && preview) {
        const active = captureNavigationIdentity();
        local = cache.read(async session => session === preview.sessionId ? restore(cache.owner) : null).then(saved => {
          if (!waiting || !active() || signal.aborted || !saved?.items.length || saved.ancestors.at(-1)?.id !== folderId) return;
          preview.show({ ancestors: saved.ancestors, items: saved.items.map(item => ({ ...item, text: item.kind === "text" ? item.text : null, url: null })) });
        }).catch(() => {});
      }
      const fresh = await request.catch(async error => {
        if (error instanceof MaterialRequestError && [401, 403, 404].includes(error.status)) {
          // Withdraw before persistent cleanup, even if the local read is late.
          waiting = false;
          if (!signal.aborted) preview?.show();
        } else {
          // A fast gateway failure must not flash an error ahead of local rows.
          await local;
        }
        throw error;
      });
      waiting = false;
      signal.throwIfAborted();
      onFresh?.(fresh);
      if (!cache) return fresh;
      const key = materialDirectoryKey(cache.owner, choirId, folderId);
      await cache.save(async () => {
        const entries = new Map(fresh.items.map(entry => [entry.id, entry]));
        const old = parseDirectory((await localDatabase.system.get(key))?.value);
        const path = fresh.ancestors;
        if (path.length && (old?.ancestors.length !== path.length || path.some((folder, i) => folder.id !== old.ancestors[i].id))) {
          for (const row of await materialDirectories(cache.owner, choirId).toArray()) {
            if (row.key === key) continue;
            const saved = parseDirectory(row.value);
            if (!saved) continue;
            const next = reconcileMaterialPath(saved, path);
            if (next !== saved) await localDatabase.system.put({ key: row.key, value: JSON.stringify(next) });
          }
        }
        const removedIds = new Set<string>();
        const revisedIds: string[] = [];
        for (const previous of old?.items ?? []) {
          const entry = entries.get(previous.id);
          if (!entry) removedIds.add(previous.id);
          else if (previous.kind === "file" && revision(previous) !== revision(entry)) {
            revisedIds.push(previous.id);
          }
        }
        await forgetMaterialEntries(cache.owner, choirId, removedIds, revisedIds);
        await localDatabase.system.put({ key, value: JSON.stringify(fresh) });
        await rememberSetlistPath(cache.owner, choirId, fresh.ancestors);
      });
      return fresh;
    },
  });
}

export function readMaterialPreview(userId: string, choirId: string, entry: MaterialEntry, path: string, online: boolean, signal: AbortSignal,
  preview?: { sessionId: string | null; show(blob: Blob): Promise<void> },
) {
  const expectedRevision = revision(entry);
  const hasCachedRevision = async (owner: string) => {
    const directory = parseDirectory((await localDatabase.system.get(materialDirectoryKey(owner, choirId, entry.parentId)))?.value);
    return directory?.items.some(item => item.id === entry.id && revision(item) === expectedRevision);
  };
  const restore = async (owner: string) => {
    if (!await hasCachedRevision(owner)) return null;
    const saved = await materialFileRecords().get(materialFileKey(owner, choirId, entry.id));
    return saved?.materialBytes?.byteLength === entry.sizeBytes && saved.value === expectedRevision
      ? new Blob([saved.materialBytes]) : null;
  };
  return readWithMaterialCache(userId, choirId, { kind: "file", id: entry.id, parentId: entry.parentId }, online, signal, {
    // Online reads already tried the scoped copy. Never restore it again
    // after a version mismatch or a failed download.
    restore: owner => online ? Promise.resolve(null) : restore(owner),
    load: async cache => {
      const key = cache && materialFileKey(cache.owner, choirId, entry.id);
      const saved = cache && await cache.read(session =>
        !preview || session === preview.sessionId ? restore(cache.owner) : Promise.resolve(null),
      ).catch(() => null);
      signal.throwIfAborted();
      if (saved) {
        await preview?.show(saved);
        signal.throwIfAborted();
        const head = await requestMaterial(path, { method: "HEAD", signal, headers: materialOwnerHeader(userId) }).catch(error => {
          if (networkFailure(error) || (error instanceof MaterialRequestError && error.status >= 500)) return null;
          throw error;
        });
        if (head && (head.status !== 200 || head.headers.get("X-Same-Page-Material-Revision") !== String(entry.updatedAt) ||
            head.headers.get("Content-Length") !== String(entry.sizeBytes))) throw new Error("material_revision_unavailable");
        return saved;
      }
      const { response, body } = await readMaterialContent(path, signal, userId);
      if (response.status !== 200 || body.byteLength !== entry.sizeBytes) throw new Error("material_body_incomplete");
      const remoteRevision = response.headers.get("X-Same-Page-Material-Revision");
      if (remoteRevision !== null && remoteRevision !== String(entry.updatedAt)) throw new Error("material_revision_unavailable");
      const blob = new Blob([body]);
      if (cache && key && remoteRevision !== null) {
        await cache.save(async () => {
          if (!await hasCachedRevision(cache.owner)) return;
          const other = (await readMaterialCatalog(cache.owner)).filter(file => file.key !== key);
          let used = body.byteLength + other.reduce((total, item) => total + item.entry.sizeBytes, 0);
          const evicted = new Set<string>();
          for (const item of other.sort((a, b) => a.savedAt - b.savedAt)) {
            if (used <= maxCachedBytes) break;
            used -= item.entry.sizeBytes;
            evicted.add(item.key);
          }
          await localDatabase.system.bulkDelete([...evicted]);
          // Some WebKit stores reject Blob records but support structured-cloned buffers.
          await materialFileRecords().put({ key, value: expectedRevision, materialBytes: body.buffer });
          await writeMaterialCatalog(cache.owner, [...other.filter(file => !evicted.has(file.key)), { key, choirId, entry, savedAt: Date.now() }]);
        });
      }
      return blob;
    },
  });
}

// A directory refresh may change the order, but cannot replace the exporting member or session.
export async function captureFolderExportAccess(userId: string, choirId: string, signal: AbortSignal) {
  const access = await captureAccess(userId, choirId, signal);
  const session = await access.read(async id => id);
  if (!session) throw new Error("material_access_unavailable");
  return async () => {
    if (await access.read(async id => id) !== session) throw new Error("material_access_changed");
  };
}

export async function captureMaterialPdf(userId: string, choirId: string, entry: MaterialEntry, online: boolean, signal: AbortSignal) {
  const path = materialFilePath(choirId, entry.id);
  const local = await readMaterialPreview(userId, choirId, entry, path, false, signal);
  return async () => {
    signal.throwIfAborted();
    if (local) return local.arrayBuffer();
    if (!online || !navigator.onLine) return null;
    // Keep denial handling, but never cache export downloads or substitute a newer revision.
    return readWithMaterialCache(userId, choirId, { kind: "file", id: entry.id, parentId: entry.parentId }, true, signal, {
      restore: async () => null,
      load: async () => {
        const { response, body } = await readMaterialContent(path, signal, userId);
        if (response.status !== 200 || response.headers.get("X-Same-Page-Material-Revision") !== String(entry.updatedAt) ||
            body.byteLength !== entry.sizeBytes) throw new Error("material_revision_unavailable");
        return body.buffer;
      },
    });
  };
}

export async function captureOrderReceipt(userId: string, choirId: string, folderId: string | undefined, signal: AbortSignal) {
  const cache = await captureAccess(userId, choirId, signal);
  return (previous: string[], order: string[]) => cache.save(async () => {
    const key = materialDirectoryKey(cache.owner, choirId, folderId ?? null);
    const saved = parseDirectory((await localDatabase.system.get(key))?.value);
    if (!saved) return;
    const next = applyOrder(saved, previous, order);
    if (next !== saved) await localDatabase.system.put({ key, value: JSON.stringify(next) });
  });
}
