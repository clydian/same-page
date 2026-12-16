import { isPublishedQuestionStorageId, publishedQuestionFiles, publishedQuestionStorageId } from "../platform/published-question-files";
import { musicXmlFiles } from "../platform/musicxml-files";
import { deleteMaterialFiles, readMaterialCatalog, storedMaterialFiles } from "../platform/material-files";
import { localDatabase, guestOwnerSystemKey, type OfflineScoreFile } from "../platform/local-database";
import { assertLocalWorkspaceActive, authenticatedLocalOwnerKey, currentLocalOwnerKey, experienceOwnerKey, type LocalWorkspace, type LocalWorkspaceOwnerKey } from "../platform/local-workspace";
import { offlineFileFenceKeys } from "./offline-file-fence";
export async function captureOfflineFileFence(workspace: LocalWorkspace) {
  return localDatabase.transaction("r", localDatabase.system, async () => {
    await assertLocalWorkspaceActive(workspace);
    return JSON.stringify((await localDatabase.system.bulkGet(offlineFileFenceKeys(workspace))).map(row => row?.value ?? ""));
  });
}
export type LocalFileScope = { ownerKey: LocalWorkspaceOwnerKey; choirId?: string; scoreId?: string };
function pdfFiles(scope: LocalFileScope) {
  const { ownerKey, choirId, scoreId } = scope;
  if (choirId && scoreId) return localDatabase.offlineScores.where("[ownerKey+choirId+scoreId]").equals([ownerKey, choirId, scoreId]);
  return localDatabase.offlineScores.where("ownerKey").equals(ownerKey)
    .filter(file => (!choirId || file.choirId === choirId) && (!scoreId || file.scoreId === scoreId));
}

function readClearableFiles(scope: LocalFileScope) {
  const questionId = isPublishedQuestionStorageId(scope.scoreId) ? scope.scoreId!.slice("sight-singing:".length) : undefined;
  return Promise.all([
    pdfFiles(scope).toArray(),
    musicXmlFiles(scope).toArray(),
    !scope.scoreId || questionId
      ? publishedQuestionFiles(scope.ownerKey, scope.choirId, questionId).filter(record => Boolean(record.blob)).toArray() : [],
  ]);
}

export type LocalFileItem = {
  kind: "scores" | "practice" | "materials";
  scope: Required<LocalFileScope>;
  size: number;
  name?: string;
  pdf?: OfflineScoreFile;
  pdfCount?: number;
  hasMusicXml?: boolean;
  currentVersionId?: string;
};

export async function localFileInventory(choirId: string, userId: string | null) {
  return localDatabase.transaction("r", [localDatabase.system, localDatabase.offlineScores, localDatabase.driveDirectories], async () => {
    const active = await currentLocalOwnerKey();
    const owner = userId ? authenticatedLocalOwnerKey(userId) : (await localDatabase.system.get(guestOwnerSystemKey(choirId)))?.value as LocalWorkspaceOwnerKey | undefined;
    const items: LocalFileItem[] = [];
    if (!owner || (userId ? active !== owner : active?.startsWith("user:"))) return { items };

    const directory = await localDatabase.driveDirectories.get(JSON.stringify([owner, choirId]));
    const scores = new Map(directory?.scores.map(score => [score.id, score]));
    for (const ownerKey of [owner, experienceOwnerKey(owner)]) {
      const [pdfs, xml, questions] = await readClearableFiles({ ownerKey, choirId });
      const groups = new Map<string, LocalFileItem>();
      const add = (scoreId: string, kind: "scores" | "practice", size: number) => {
        let item = groups.get(scoreId);
        if (!item) {
          const score = scores.get(scoreId);
          item = { kind, scope: { ownerKey, choirId, scoreId }, size: 0, name: score?.fileName, currentVersionId: score?.currentVersion.id };
          groups.set(scoreId, item);
        }
        item.size += size;
        return item;
      };
      for (const pdf of pdfs) {
        const item = add(pdf.scoreId, "scores", pdf.blob?.size ?? 0);
        item.pdfCount = (item.pdfCount ?? 0) + 1;
        if (!item.pdf || pdf.active > item.pdf.active || (pdf.active === item.pdf.active && pdf.verifiedAt > item.pdf.verifiedAt)) item.pdf = pdf;
      }
      for (const file of xml) {
        const [, , , scoreId] = JSON.parse(file.key) as string[];
        if (!scoreId || !file.blob) continue;
        const item = add(scoreId, "scores", file.blob.size);
        item.hasMusicXml = true;
        item.name ??= cachedName(file.value, "score");
      }
      for (const file of questions) {
        const [, , , id, version] = JSON.parse(file.key);
        if (typeof id !== "string" || typeof version !== "number") continue;
        const item = add(publishedQuestionStorageId(id), "practice", file.blob!.size);
        item.name ??= cachedName(file.value, "question");
      }
      items.push(...groups.values());
      const catalog = new Map((await readMaterialCatalog(ownerKey)).filter(file => file.choirId === choirId).map(file => [file.key, file.entry.name]));
      for (const file of await storedMaterialFiles(ownerKey, choirId)) {
        const [, , , scoreId] = JSON.parse(file.key) as string[];
        if (file.materialBytes && scoreId?.startsWith("material:")) {
          items.push({ kind: "materials", scope: { ownerKey, choirId, scoreId }, size: file.materialBytes.byteLength, name: catalog.get(file.key) });
        }
      }
    }
    return { items, driveName: directory?.choir.name };
  });
}

function cachedName(value: string, kind: "score" | "question") {
  try {
    const data = JSON.parse(value);
    const name = kind === "score" ? data?.scoreName : data?.question?.title;
    return typeof name === "string" && name.trim() ? name : undefined;
  } catch { return undefined; }
}

export async function clearLocalFiles(scope: LocalFileScope) {
  return localDatabase.transaction("rw", [localDatabase.system, localDatabase.offlineScores, localDatabase.offlineSnapshots], async () => {
    const owner = await currentLocalOwnerKey();
    const baseOwnerKey = scope.ownerKey.replace(/^experience:/, "");
    if (baseOwnerKey.startsWith("user:") ? owner !== baseOwnerKey : owner?.startsWith("user:") || !scope.choirId || (await localDatabase.system.get(guestOwnerSystemKey(scope.choirId)))?.value !== baseOwnerKey) throw new Error("local_workspace_owner_changed");
    const key = JSON.stringify(["offline-files", scope.ownerKey, ...(scope.choirId ? [scope.choirId] : []), ...(scope.scoreId ? [scope.scoreId] : [])]);
    await localDatabase.system.put({ key, value: crypto.randomUUID() });
    const [files, xml, questionCopies] = await readClearableFiles(scope);
    await localDatabase.system.bulkDelete(questionCopies.map(file => file.key));
    const materialBytes = await deleteMaterialFiles(scope.ownerKey, scope.choirId, scope.scoreId);
    await localDatabase.system.bulkDelete(xml.map(file => file.key));
    await localDatabase.offlineScores.bulkDelete(files.map(file => file.key));
    await localDatabase.offlineSnapshots.bulkDelete(files.map(file => file.key));
    return [...files, ...xml, ...questionCopies].reduce((bytes, file) => bytes + (file.blob?.size ?? 0), materialBytes);
  });
}
