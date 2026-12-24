import { z } from "zod";
import { readLogoutFence } from "../auth/logout-fence";
import { localDatabase, type LocalDriveDirectory } from "../platform/local-database";
import { authenticatedLocalOwnerKey, createLocalWorkspace, withLocalWorkspaceTransaction, type LocalWorkspace } from "../platform/local-workspace";

// Only display values belong here. Parsing also strips billing and permissions.
export const usageTotals = z.object({
  usedBytes: z.number(), limitBytes: z.number(), scoreCount: z.number(),
  memberCount: z.number(), memberLimit: z.number().nullable(), scoreLimit: z.number().nullable(),
  storageBreakdown: z.object({ scoresBytes: z.number(), materialsBytes: z.number() }).nullable().optional(),
});
const metrics = usageTotals.partial({ memberCount: true, memberLimit: true, scoreLimit: true });
export type DriveUsageSummary = z.infer<typeof metrics>;
// Only project display values. No member IDs, grants, audit history, invitation links or file names.
const settingsSummary = z.object({
  guestAdmissionMode: z.enum(["open", "invite"]).optional(),
  layers: z.array(z.object({ name: z.string(), active: z.number() })).optional(),
  memberCount: z.number().optional(),
  memberNames: z.array(z.string()).optional(),
  trashCount: z.number().optional(),
});
export type SettingsSummary = z.infer<typeof settingsSummary>;
const snapshot = z.object({ settings: settingsSummary.optional(), name: z.string().nullable(), requestedAt: z.number(), usage: metrics.optional() });
type Snapshot = z.infer<typeof snapshot>;
const key = (scope: LocalWorkspace) => JSON.stringify(["drive-usage-v1", scope.ownerKey, scope.choirId]);
export const isDriveUsageKey = (value: string, owner: string) => value.startsWith(JSON.stringify(["drive-usage-v1", owner]).slice(0, -1) + ",");

async function readSnapshot(scope: LocalWorkspace) {
  const row = await localDatabase.system.get(key(scope));
  if (!row) return;
  try { return snapshot.safeParse(JSON.parse(row.value)).data; } catch { return; }
}

function put(scope: LocalWorkspace, value: Snapshot) {
  return localDatabase.system.put({ key: key(scope), value: JSON.stringify(value) });
}

export function clearDriveUsage(scope: LocalWorkspace) {
  return localDatabase.system.delete(key(scope));
}

function fromDirectory(directory: LocalDriveDirectory, requestedAt: number, saved?: Snapshot) {
  const { storage, scores, choir } = directory;
  const previous = saved?.usage;
  const usage = storage ? { ...previous, ...storage, scoreCount: scores.length,
    storageBreakdown: previous?.usedBytes === storage.usedBytes ? previous.storageBreakdown : undefined } : previous;
  return { name: choir.name, requestedAt, usage, settings: { ...saved?.settings, guestAdmissionMode: choir.guestAdmissionMode } };
}

// Runs in the directory write transaction. Order shared totals by request
// start, so a slow bootstrap cannot undo a later usage refresh (or vice versa).
export async function syncDriveInfo(scope: LocalWorkspace, directory: LocalDriveDirectory, change: number | "name" | "scores") {
  if (!directory.membership || directory.accessRevoked) return clearDriveUsage(scope);
  const saved = await readSnapshot(scope);
  if (saved?.name === null && typeof change !== "number") return;
  if (!saved) return put(scope, fromDirectory(directory, typeof change === "number" ? change : Date.now()));
  if (change === "name") return put(scope, { ...saved, name: directory.choir.name });
  if (change === "scores") return put(scope, { ...saved, requestedAt: Date.now(),
    usage: saved.usage && { ...saved.usage, scoreCount: directory.scores.length } });
  if (change >= saved.requestedAt) return put(scope, fromDirectory(directory, change, saved));
}

export function saveSettingsSummary(userId: string, choirId: string, name: string, patch: SettingsSummary, signal: AbortSignal) {
  const scope = createLocalWorkspace(authenticatedLocalOwnerKey(userId), choirId, "");
  return withLocalWorkspaceTransaction(scope, "rw", [], async () => {
    const saved = await readSnapshot(scope);
    signal.throwIfAborted();
    // Only the directory can reopen a revoked drive.
    if (saved?.name === null || (await readLogoutFence())?.userId === userId) return;
    const settings = settingsSummary.parse({ ...saved?.settings, ...patch });
    if (JSON.stringify(settings) === JSON.stringify(saved?.settings)) return;
    signal.throwIfAborted();
    return put(scope, { ...(saved ?? { name, requestedAt: 0 }), settings });
  });
}

export function denyDriveInfo(userId: string, choirId: string, signal: AbortSignal) {
  const scope = createLocalWorkspace(authenticatedLocalOwnerKey(userId), choirId, "");
  return withLocalWorkspaceTransaction(scope, "rw", [], () => {
    signal.throwIfAborted();
    return put(scope, { name: null, requestedAt: Date.now() });
  });
}

export function saveDriveUsageSummary(scope: LocalWorkspace, data: z.infer<typeof usageTotals>, requestedAt: number, signal: AbortSignal) {
  return withLocalWorkspaceTransaction(scope, "rw", [localDatabase.driveDirectories], async () => {
    const saved = await readSnapshot(scope);
    if (saved?.name === null && saved.requestedAt >= requestedAt) return;
    const directory = saved?.name != null ? undefined : await localDatabase.driveDirectories.get(JSON.stringify([scope.ownerKey, scope.choirId]));
    signal.throwIfAborted();

    const name = saved?.name ?? (directory?.membership && !directory.accessRevoked ? directory.choir.name : undefined);
    if (name === undefined) return;
    const totals = usageTotals.parse(data);
    if (saved?.usage && saved.requestedAt > requestedAt) {
      if (saved.usage.memberCount !== undefined) return;
      const { memberCount, memberLimit, scoreLimit } = totals;
      return put(scope, { ...saved, usage: { ...saved.usage, memberCount, memberLimit, scoreLimit } });
    }
    return put(scope, { name, requestedAt, usage: totals, settings: saved?.settings });
  });
}

export function readDriveInfo(userId: string, choirId: string) {
  const scope = createLocalWorkspace(authenticatedLocalOwnerKey(userId), choirId, "");
  return withLocalWorkspaceTransaction(scope, "r", [localDatabase.driveDirectories], async () => {
    if ((await readLogoutFence())?.userId === userId) return null;
    const saved = await readSnapshot(scope);
    // A denial suppresses fallback to a directory left by an older client.
    if (saved) return saved.name === null ? null : { userId, choirId, name: saved.name, usage: saved.usage, settings: saved.settings };
    // Older installations have only the full offline directory.
    const directory = await localDatabase.driveDirectories.get(JSON.stringify([scope.ownerKey, choirId]));
    if (!directory?.membership || directory.accessRevoked) return null;
    return { userId, choirId, ...fromDirectory(directory, 0) };
  });
}
