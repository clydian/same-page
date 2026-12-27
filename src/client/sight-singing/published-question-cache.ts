import Dexie from 'dexie';
import { publishedQuestionSchema, SIGHT_SINGING_SCORE_MAX_BYTES, type PracticeQuestionType, type PublishedQuestion } from '../../shared/sight-singing';
import { readAvailableOfflineSession } from '../auth/offline-session';
import { readOfflineFileBytes, sha256Hex } from '../offline/offline-score-verification';
import { ACTIVE_LOCAL_OWNER_KEY, localDatabase, type SystemRecord } from '../platform/local-database';
import { captureOfflineFileFence } from '../offline/preparation-tasks';
import { authenticatedLocalOwnerKey, captureLocalWorkspaceSession, createLocalWorkspace, withLocalWorkspaceTransaction } from '../platform/local-workspace';
import { publishedQuestionFilePrefix, publishedQuestionFiles, publishedQuestionStorageId } from '../platform/published-question-files';

export type PublishedQuestionScope = { userId: string; choirId: string; sessionId: string };
const prefix = (scope: PublishedQuestionScope) => publishedQuestionFilePrefix(authenticatedLocalOwnerKey(scope.userId), scope.choirId);
// Keep the deployed sight-singing keys. Question IDs are unique within a drive.
const catalogKey = (scope: PublishedQuestionScope, type: PracticeQuestionType) => prefix(scope) + (type === 'rhythm' ? '"rhythm-catalog"]' : '"catalog"]');
const copyKey = (scope: PublishedQuestionScope, { id, version }: Pick<PublishedQuestion, 'id' | 'version'>) => prefix(scope) + `${JSON.stringify(id)},${version}]`;
const questionType = (question: PublishedQuestion) => question.exerciseType ?? 'sight-singing';
const driveKey = (scope: PublishedQuestionScope) => JSON.stringify([authenticatedLocalOwnerKey(scope.userId), scope.choirId]);

type Catalog = { sessionId: string; expiresAt: number; checkedAt: number; versions: Record<string, number>; metadata?: Record<string, PublishedQuestion> };
type Copy = { sessionId: string; question: PublishedQuestion; sha256: string; savedAt: number };
const MAX_COPIES = 24;
const MAX_BYTES = 2 * SIGHT_SINGING_SCORE_MAX_BYTES;

function decodeCopy(row: SystemRecord | undefined, scope: PublishedQuestionScope) {
  if (!row?.blob || row.blob.size < 1 || row.blob.size > SIGHT_SINGING_SCORE_MAX_BYTES) return null;
  try {
    const data: Copy = JSON.parse(row.value);
    const question = publishedQuestionSchema.parse(data.question);
    if (data.sessionId !== scope.sessionId || row.key !== copyKey(scope, question) || typeof data.sha256 !== 'string' || !Number.isFinite(data.savedAt)) return null;
    return { ...data, question, blob: row.blob, key: row.key };
  } catch { return null; }
}

function readCatalog(scope: PublishedQuestionScope, type: PracticeQuestionType) {
  return localDatabase.system.get(catalogKey(scope, type)).then((row): Catalog | null => {
    try { return row ? JSON.parse(row.value) : null; }
    catch { return null; }
  });
}

async function captureWorkspace(scope: PublishedQuestionScope, id = '') {
  return captureLocalWorkspaceSession(createLocalWorkspace(authenticatedLocalOwnerKey(scope.userId), scope.choirId, id));
}

function currentSession(scope: PublishedQuestionScope) {
  return readAvailableOfflineSession(scope.userId).then(session => session?.sessionId === scope.sessionId ? session : null);
}

function currentCatalog(scope: PublishedQuestionScope, type: PracticeQuestionType) {
  return Dexie.Promise.all([currentSession(scope), readCatalog(scope, type)]).then(([session, catalog]) =>
    session && catalog?.sessionId === session.sessionId && Math.min(session.expiresAt, catalog.expiresAt) > Date.now()
      ? { ...catalog, expiresAt: Math.min(session.expiresAt, catalog.expiresAt) } : null);
}

async function captureCatalogUpdate(scope: PublishedQuestionScope, signal: AbortSignal) {
  const checkedAt = Date.now();
  const workspace = await captureWorkspace(scope);
  return (updates: [PracticeQuestionType, PublishedQuestion[]][]) => withLocalWorkspaceTransaction(workspace, 'rw', [], async () => {
    signal.throwIfAborted();
    const session = await currentSession(scope);
    if (!session) return;
    const versionsByType = new Map<PracticeQuestionType, Catalog['versions']>();
    for (const [type, questions] of updates) {
      const previous = await readCatalog(scope, type);
      if (previous?.sessionId === scope.sessionId && previous.checkedAt > checkedAt) continue;
      const versions = Object.fromEntries(questions.map(question => [question.id, question.version]));
      const catalog: Catalog = { sessionId: scope.sessionId, expiresAt: session.expiresAt, checkedAt, versions,
        metadata: Object.fromEntries(questions.map(question => [question.id, { ...question, canEdit: false }])) };
      await localDatabase.system.put({ key: catalogKey(scope, type), value: JSON.stringify(catalog) });
      versionsByType.set(type, versions);
    }
    if (versionsByType.size === 0) return;

    const obsolete = await publishedQuestionFiles(workspace.ownerKey, scope.choirId).filter(row => {
      if (!row.blob) return false;
      const copy = decodeCopy(row, scope);
      if (!copy) return true;
      const versions = versionsByType.get(questionType(copy.question));
      return versions !== undefined && versions[copy.question.id] !== copy.question.version;
    }).primaryKeys();
    await localDatabase.system.bulkDelete(obsolete);
    signal.throwIfAborted();
  });
}

export async function capturePublishedCatalog(scope: PublishedQuestionScope, type: PracticeQuestionType, signal: AbortSignal) {
  const update = await captureCatalogUpdate(scope, signal);
  return (questions: PublishedQuestion[]) => update([[type, questions]]);
}

export async function forgetPublishedQuestionAccess(scope: PublishedQuestionScope, signal: AbortSignal) {
  const update = await captureCatalogUpdate(scope, signal);
  // Both catalogs share the same membership gate and copy store.
  await update([['sight-singing', []], ['rhythm', []]]);
}

// A confirmed write invalidates the exact old tuple even if the subsequent
// background list request cannot reach the server.
export async function recordPublishedQuestionChange(scope: PublishedQuestionScope, type: PracticeQuestionType, id: string, question: PublishedQuestion | null, signal: AbortSignal) {
  const checkedAt = Date.now();
  const workspace = await captureWorkspace(scope);
  await withLocalWorkspaceTransaction(workspace, 'rw', [], async () => {
    signal.throwIfAborted();
    const catalog = await currentCatalog(scope, type);
    if (!catalog || catalog.checkedAt > checkedAt) return;
    if (!question || catalog.versions[id] !== question.version) await publishedQuestionFiles(workspace.ownerKey, scope.choirId, id).delete();
    catalog.metadata ??= {};
    if (question) {
      catalog.versions[id] = question.version;
      catalog.metadata[id] = { ...question, canEdit: false };
    } else {
      delete catalog.versions[id];
      delete catalog.metadata[id];
    }
    await localDatabase.system.put({ key: catalogKey(scope, type), value: JSON.stringify({ ...catalog, checkedAt }) });
    signal.throwIfAborted();
  });
}

function hasDriveMembership(scope: PublishedQuestionScope) {
  return localDatabase.driveDirectories.get(driveKey(scope)).then(drive =>
    Boolean(drive?.membership && !drive.accessRevoked && !drive.choir.isPreviewEntry));
}

export function readPublishedQuestionCopies(scope: PublishedQuestionScope, type?: PracticeQuestionType) {
  const owner = authenticatedLocalOwnerKey(scope.userId);
  // Schedule the IndexedDB reads together so the transaction stays alive
  // inside Dexie's live query on browsers with native async/await.
  return localDatabase.transaction('r', [localDatabase.system, localDatabase.driveDirectories], () =>
    Dexie.Promise.all([
      localDatabase.system.get(ACTIVE_LOCAL_OWNER_KEY), hasDriveMembership(scope),
      type === 'rhythm' ? null : currentCatalog(scope, 'sight-singing'),
      type === 'sight-singing' ? null : currentCatalog(scope, 'rhythm'),
      publishedQuestionFiles(owner, scope.choirId).toArray(),
    ]).then(([active, member, singing, rhythm, rows]) => {
      if (active?.value !== owner || !member || (!singing && !rhythm)) return null;
      const catalogs = { 'sight-singing': singing, rhythm };
      const copies = rows.map(row => decodeCopy(row, scope)).filter(copy => copy !== null)
        .filter(copy => catalogs[questionType(copy.question)]?.versions[copy.question.id] === copy.question.version)
        .map(copy => {
          // A late blob save can contain older metadata for the same immutable edition.
          const fresh = catalogs[questionType(copy.question)]?.metadata?.[copy.question.id];
          if (!fresh) return copy;
          const parsed = publishedQuestionSchema.safeParse(fresh);
          return parsed.success && parsed.data.id === copy.question.id && parsed.data.version === copy.question.version
            ? { ...copy, question: { ...parsed.data, canEdit: false } } : null;
        }).filter(copy => copy !== null);
      return { expiresAt: Math.min(singing?.expiresAt ?? Infinity, rhythm?.expiresAt ?? Infinity), copies };
    }));
}

export async function capturePublishedQuestionCopy(scope: PublishedQuestionScope, question: PublishedQuestion, signal: AbortSignal) {
  const workspace = await captureWorkspace(scope, publishedQuestionStorageId(question.id));
  const fence = await captureOfflineFileFence(workspace);
  const key = copyKey(scope, question);
  const hasAccess = async () => {
    signal.throwIfAborted();
    return await hasDriveMembership(scope) &&
      (await currentCatalog(scope, questionType(question)))?.versions[question.id] === question.version &&
      fence === await captureOfflineFileFence(workspace);
  };
  return {
    async read() {
      const copy = await withLocalWorkspaceTransaction(workspace, 'r', [localDatabase.driveDirectories], async () =>
        await hasAccess() ? decodeCopy(await localDatabase.system.get(key), scope) : null);
      if (!copy) return null;
      const bytes = await readOfflineFileBytes(copy.blob);
      if (await sha256Hex(bytes) !== copy.sha256) return null;
      return await withLocalWorkspaceTransaction(workspace, 'r', [localDatabase.driveDirectories], async () =>
        await hasAccess() && Boolean(await localDatabase.system.get(key)) ? new Uint8Array(bytes) : null);
    },
    async save(bytes: Uint8Array<ArrayBuffer>, task: AbortSignal) {
      task.throwIfAborted();
      const blob = new Blob([bytes]);
      const value = JSON.stringify({ sessionId: scope.sessionId, question: { ...question, canEdit: false }, sha256: await sha256Hex(await blob.arrayBuffer()), savedAt: Date.now() } satisfies Copy);
      await withLocalWorkspaceTransaction(workspace, 'rw', [localDatabase.driveDirectories], async () => {
        task.throwIfAborted();
        if (!await hasAccess()) return;
        await localDatabase.system.put({ key, value, blob });
        const copies = (await publishedQuestionFiles(workspace.ownerKey).toArray()).filter(row => row.blob)
          .sort((a, b) => (JSON.parse(b.value) as Copy).savedAt - (JSON.parse(a.value) as Copy).savedAt);
        let total = 0;
        await localDatabase.system.bulkDelete(copies.filter((row, index) => {
          total += row.blob!.size;
          return index >= MAX_COPIES || total > MAX_BYTES;
        }).map(row => row.key));
        task.throwIfAborted();
      });
    },
  };
}
