import { localDatabase, type SystemRecord } from "./local-database";
import type { MaterialEntry } from "../../shared/drive-materials";

const prefix = (kind: string, owner: string, choirId?: string) =>
  JSON.stringify([kind, owner, ...(choirId === undefined ? [] : [choirId])]).slice(0, -1) + ",";

export const materialStorageId = (id: string) => `material:${id}`;
export type StoredMaterial = { key: string; choirId: string; entry: MaterialEntry; savedAt: number };
type MaterialFileRecord = SystemRecord & { materialBytes: ArrayBuffer };
// These extra values belong only to our keys in the existing system store.
export const materialFileRecords = () => localDatabase.table<MaterialFileRecord, string>("system");
const catalogKey = (owner: string) => JSON.stringify(["material-catalog", owner]);

export async function readMaterialCatalog(owner: string): Promise<StoredMaterial[]> {
  const catalog = await localDatabase.system.get(catalogKey(owner));
  try { return catalog ? JSON.parse(catalog.value) as StoredMaterial[] : []; }
  catch { return []; }
}
export async function writeMaterialCatalog(owner: string, files: StoredMaterial[]) {
  await localDatabase.system.put({ key: catalogKey(owner), value: JSON.stringify(files) });
}
export async function deleteMaterialFiles(owner: string, choirId?: string, storageId?: string) {
  if (storageId !== undefined && !storageId.startsWith("material:")) return 0;
  const files = await readMaterialCatalog(owner);
  const remove = files.filter(file => (choirId === undefined || file.choirId === choirId) &&
    (storageId === undefined || materialStorageId(file.entry.id) === storageId));
  if (storageId !== undefined && choirId !== undefined) {
    await localDatabase.system.delete(JSON.stringify(["offline-material", owner, choirId, storageId]));
  } else {
    await localDatabase.system.where("key").startsWith(prefix("offline-material", owner, choirId)).delete();
  }
  if (!remove.length) return 0;
  const keys = new Set(remove.map(file => file.key));
  await writeMaterialCatalog(owner, files.filter(file => !keys.has(file.key)));
  return remove.reduce((total, file) => total + file.entry.sizeBytes, 0);
}
export function isMaterialCacheKey(key: string, owner: string) {
  return key === catalogKey(owner) || ["offline-material", "material-directory", "material-fence"].some(kind => key.startsWith(prefix(kind, owner)));
}
export const materialFileKey = (owner: string, choirId: string, id: string) =>
  JSON.stringify(["offline-material", owner, choirId, materialStorageId(id)]);
export const materialDirectoryKey = (owner: string, choirId: string, folderId?: string | null) =>
  JSON.stringify(["material-directory", owner, choirId, folderId ?? null]);
export const materialDirectories = (owner: string, choirId: string) =>
  localDatabase.system.where("key").startsWith(prefix("material-directory", owner, choirId));
export const materialFenceKey = (owner: string, choirId: string) => JSON.stringify(["material-fence", owner, choirId]);

// Used in the same transaction as a confirmed drive access revocation.
export async function clearDriveMaterialCache(owner: string, choirId: string) {
  await deleteMaterialFiles(owner, choirId);
  await materialDirectories(owner, choirId).delete();
  await localDatabase.system.put({ key: materialFenceKey(owner, choirId), value: crypto.randomUUID() });
}
