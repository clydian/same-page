import { materialDirectorySchema, type MaterialEntry } from "../../shared/drive-materials";
import { networkFailure } from "../../shared/read-transport";
import { readAvailableOfflineSession } from "../auth/offline-session";
import { offlineFileFenceKeys } from "../offline/offline-file-fence";
import { localDatabase } from "../platform/local-database";
import { authenticatedLocalOwnerKey, captureLocalWorkspaceSession, createLocalWorkspace, withLocalWorkspaceTransaction } from "../platform/local-workspace";
import { clearDriveMaterialCache, deleteMaterialFiles, materialDirectories, materialDirectoryKey, materialFenceKey, materialFileKey, materialFileRecords, materialStorageId, readMaterialCatalog, writeMaterialCatalog } from "../platform/material-files";
import { captureNavigationIdentity } from "../settings/navigation-events";
import { loadMaterials, MaterialRequestError, readMaterialContent } from "./materials-api";

const maxCachedBytes = 100 * 1024 * 1024;
const revision = (entry: MaterialEntry) => JSON.stringify([entry.updatedAt, entry.sizeBytes]);

function parseDirectory(value?: string) {
  try { return value ? materialDirectorySchema.parse(JSON.parse(value)) : undefined; }
  catch { return undefined; }
}

async function captureAccess(userId: string, choirId: string, signal: AbortSignal, id?: string) {
  const owner = authenticatedLocalOwnerKey(userId);
  const current = captureNavigationIdentity();
  const workspace = await captureLocalWorkspaceSession(createLocalWorkspace(owner, choirId, id ? materialStorageId(id) : "materials"));
  const fence = materialFenceKey(owner, choirId);
  const fenceKeys = [fence, ...(id ? offlineFileFenceKeys(workspace) : [])];
  const fences = async () => (await localDatabase.system.bulkGet(fenceKeys)).map(row => row?.value);
  const started = await withLocalWorkspaceTransaction(workspace, "r", [], fences);
  const verify = async (checkNavigation = true) => {
    signal.throwIfAborted();
    if ((checkNavigation && !current()) || (await fences()).some((value, index) => value !== started[index])) throw new Error("material_access_changed");
  };
  return {
    owner,
    save: (apply: () => Promise<void>) => withLocalWorkspaceTransaction(workspace, "rw", [], async () => {
      await verify();
      await apply();
      await verify();
    }).catch(() => {}),
    read: <T>(read: () => Promise<T>) => withLocalWorkspaceTransaction(workspace, "r", [localDatabase.driveDirectories], async () => {
      await verify(false);
      const directory = await localDatabase.driveDirectories.get(JSON.stringify([owner, choirId]));
      if (!directory?.membership || directory.accessRevoked || !await readAvailableOfflineSession(userId)) return null;
      const result = await read();
      await verify(false);
      return result;
    }),
    invalidate: (item?: { id: string; parentId?: string | null }) => withLocalWorkspaceTransaction(workspace, "rw", [], async () => {
      signal.throwIfAborted();
      if ((await localDatabase.system.get(fence))?.value !== started[0]) return;
      if (!item) return clearDriveMaterialCache(owner, choirId);
      await forgetItem(owner, choirId, item.id, item.parentId);
      await localDatabase.system.put({ key: fence, value: crypto.randomUUID() });
    }),
  };
}

async function forgetItem(owner: string, choirId: string, entryId: string, parentId?: string | null) {
  await deleteMaterialFiles(owner, choirId, materialStorageId(entryId));
  const parentKey = materialDirectoryKey(owner, choirId, parentId);
  const parent = parseDirectory((await localDatabase.system.get(parentKey))?.value);
  if (parent) await localDatabase.system.put({ key: parentKey, value: JSON.stringify({ ...parent, items: parent.items.filter(item => item.id !== entryId) }) });
  for (const row of await materialDirectories(owner, choirId).toArray()) {
    if (row.key !== materialDirectoryKey(owner, choirId, entryId) && !parseDirectory(row.value)?.ancestors.some(folder => folder.id === entryId)) continue;
    for (const item of parseDirectory(row.value)?.items ?? []) {
      if (item.kind === "file") await deleteMaterialFiles(owner, choirId, materialStorageId(item.id));
    }
    await localDatabase.system.delete(row.key);
  }
}

export async function forgetRemovedMaterial(userId: string, choirId: string, entry: MaterialEntry, signal: AbortSignal) {
  const cache = await captureAccess(userId, choirId, signal);
  await cache.invalidate(entry);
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
    if (cache && error instanceof MaterialRequestError) {
      if (error.status === 401 || error.status === 403) await cache.invalidate().catch(() => {});
      else if (error.status === 404 && target.id) {
        await cache.invalidate({ id: target.id, parentId: target.kind === "file" ? target.parentId : undefined }).catch(() => {});
      }
    }
    signal.throwIfAborted();
    if (networkFailure(error)) return restore();
    throw error;
  }
}

export function readMaterialDirectory(
  userId: string, choirId: string, folderId: string | undefined, online: boolean, signal: AbortSignal,
  { requireFresh = false } = {},
) {
  return readWithMaterialCache(userId, choirId, { kind: "folder", id: folderId }, online, signal, {
    restore: async owner => requireFresh ? null : parseDirectory((await localDatabase.system.get(materialDirectoryKey(owner, choirId, folderId)))?.value),
    load: async cache => {
      const fresh = await loadMaterials(choirId, folderId, signal, userId);
      if (!cache) return fresh;
      const key = materialDirectoryKey(cache.owner, choirId, folderId);
      await cache.save(async () => {
        const entries = new Map(fresh.items.map(entry => [entry.id, entry]));
        const old = parseDirectory((await localDatabase.system.get(key))?.value);
        for (const previous of old?.items ?? []) {
          const entry = entries.get(previous.id);
          if (!entry) await forgetItem(cache.owner, choirId, previous.id, previous.parentId);
          else if (previous.kind === "file" && revision(previous) !== revision(entry)) {
            await deleteMaterialFiles(cache.owner, choirId, materialStorageId(previous.id));
          }
        }
        await localDatabase.system.put({ key, value: JSON.stringify(fresh) });
      });
      return fresh;
    },
  });
}

export function readMaterialPreview(userId: string, choirId: string, entry: MaterialEntry, path: string, online: boolean, signal: AbortSignal) {
  const expectedRevision = revision(entry);
  const hasCachedRevision = async (owner: string) => {
    const directory = parseDirectory((await localDatabase.system.get(materialDirectoryKey(owner, choirId, entry.parentId)))?.value);
    return directory?.items.some(item => item.id === entry.id && revision(item) === expectedRevision);
  };
  return readWithMaterialCache(userId, choirId, { kind: "file", id: entry.id, parentId: entry.parentId }, online, signal, {
    restore: async owner => {
      if (!await hasCachedRevision(owner)) return null;
      const saved = await materialFileRecords().get(materialFileKey(owner, choirId, entry.id));
      return saved?.materialBytes?.byteLength === entry.sizeBytes && saved.value === expectedRevision
        ? new Blob([saved.materialBytes]) : null;
    },
    load: async cache => {
      const { response, body } = await readMaterialContent(path, signal, userId);
      if (response.status !== 200 || body.byteLength !== entry.sizeBytes) throw new Error("material_body_incomplete");
      const blob = new Blob([body]);
      if (cache && response.headers.get("X-Same-Page-Material-Revision") === String(entry.updatedAt)) {
        const key = materialFileKey(cache.owner, choirId, entry.id);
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

export async function listLocalMaterials(userId: string, choirId: string) {
  const owner = authenticatedLocalOwnerKey(userId);
  const workspace = createLocalWorkspace(owner, choirId, "materials");
  return withLocalWorkspaceTransaction(workspace, "r", [localDatabase.driveDirectories], async () => {
    const drive = await localDatabase.driveDirectories.get(JSON.stringify([owner, choirId]));
    if (!drive?.membership || drive.accessRevoked || !await readAvailableOfflineSession(userId)) return [];
    return (await readMaterialCatalog(owner)).filter(file => file.choirId === choirId).map(({ key, entry }) => ({
      key, entry, size: entry.sizeBytes, scope: { ownerKey: owner, choirId, scoreId: materialStorageId(entry.id) },
    }));
  });
}
