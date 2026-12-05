import { getCurrentLocale, getMessages, type AppLocale } from "../../i18n";
import { isPublishedQuestionStorageId, publishedQuestionFiles } from "../platform/published-question-files";
import { musicXmlFiles } from "../platform/musicxml-files";
import { deleteMaterialFiles } from "../platform/material-files";
import { localDatabase, guestOwnerSystemKey } from "../platform/local-database";
import { assertLocalWorkspaceActive, currentLocalOwnerKey, type LocalWorkspace, type LocalWorkspaceOwnerKey } from "../platform/local-workspace";
import { offlineFileFenceKeys } from "./offline-file-fence";
export async function captureOfflineFileFence(workspace: LocalWorkspace) {
  return localDatabase.transaction("r", localDatabase.system, async () => {
    await assertLocalWorkspaceActive(workspace);
    return JSON.stringify((await localDatabase.system.bulkGet(offlineFileFenceKeys(workspace))).map(row => row?.value ?? ""));
  });
}
export async function listLocalFiles(locale: AppLocale = getCurrentLocale()) {
  return localDatabase.transaction("r", [localDatabase.system, localDatabase.offlineScores, localDatabase.driveDirectories], async () => {
    const t = getMessages(locale, "reader");
    const owner = await currentLocalOwnerKey();
    const directories = await localDatabase.driveDirectories.toArray();
    const files = (await localDatabase.offlineScores.toArray()).map(file => ({ ...file, driveName: directories.find(drive => drive.ownerKey === file.ownerKey.replace(/^experience:/, "") && drive.choirId === file.choirId)?.choir.name ?? t("drive") }));
    if (owner?.startsWith("user:")) return files.filter(file => file.ownerKey === owner || file.ownerKey === `experience:${owner}`);
    const guests = await localDatabase.system.bulkGet(files.map(file => guestOwnerSystemKey(file.choirId)));
    return files.filter((file, i) => file.ownerKey.replace(/^experience:/, "").startsWith("guest:") && guests[i]?.value === file.ownerKey.replace(/^experience:/, ""));
  });
}
export type LocalFileScope = { ownerKey: LocalWorkspaceOwnerKey; choirId?: string; scoreId?: string };
export async function clearLocalFiles(scope: LocalFileScope) {
  return localDatabase.transaction("rw", [localDatabase.system, localDatabase.offlineScores, localDatabase.offlineSnapshots], async () => {
    const owner = await currentLocalOwnerKey();
    const baseOwnerKey = scope.ownerKey.replace(/^experience:/, "");
    if (baseOwnerKey.startsWith("user:") ? owner !== baseOwnerKey : owner?.startsWith("user:") || !scope.choirId || (await localDatabase.system.get(guestOwnerSystemKey(scope.choirId)))?.value !== baseOwnerKey) throw new Error("local_workspace_owner_changed");
    const key = JSON.stringify(["offline-files", scope.ownerKey, ...(scope.choirId ? [scope.choirId] : []), ...(scope.scoreId ? [scope.scoreId] : [])]);
    await localDatabase.system.put({ key, value: crypto.randomUUID() });
    const questionId = isPublishedQuestionStorageId(scope.scoreId) ? scope.scoreId!.slice('sight-singing:'.length) : null;
    const questionCopies = !scope.scoreId || questionId
      ? await publishedQuestionFiles(scope.ownerKey, scope.choirId, questionId ?? undefined).filter(record => Boolean(record.blob)).toArray() : [];
    await localDatabase.system.bulkDelete(questionCopies.map(file => file.key));
    const files = await localDatabase.offlineScores.where("ownerKey").equals(scope.ownerKey)
      .filter(file => (!scope.choirId || file.choirId === scope.choirId) && (!scope.scoreId || file.scoreId === scope.scoreId)).toArray();
    const xml = await musicXmlFiles(scope).toArray();
    const materialBytes = await deleteMaterialFiles(scope.ownerKey, scope.choirId, scope.scoreId);
    await localDatabase.system.bulkDelete(xml.map(file => file.key));
    await localDatabase.offlineScores.bulkDelete(files.map(file => file.key));
    await localDatabase.offlineSnapshots.bulkDelete(files.map(file => file.key));
    return [...files, ...xml, ...questionCopies].reduce((bytes, file) => bytes + (file.blob?.size ?? 0), materialBytes);
  });
}
