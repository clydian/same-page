import { validateMusicXmlSource } from '@same-page/player/format';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { attachmentFormat, attachmentNameSchema } from '../../src/shared/attachments';
import {
  libraryPiece, type CatalogFields, type SingingManifest, publishQuestionSchema, reuseQuestionSnapshotSchema, SIGHT_SINGING_SCORE_MAX_BYTES, uploadQuestionSchema,
  type PracticeQuestionType, type PublishedQuestion, type QuestionBeats, type QuestionPublication,
} from '../../src/shared/sight-singing';
import { scoreDisplayName } from '../../src/shared/score-display-name';
import { AttachmentError } from '../attachments/storage';
import { AuthorizationError } from '../auth/authorization';
import type { AppEnvironment } from '../env';
import { operationPredicate, requireDriveOwner } from '../permissions/access';
import { serveStoredFile } from '../scores/serve-file';
import { limitDriveMutation } from '../security/drive-rate-limit';
import { resolveContextPrincipal } from '../auth/context-principal';
import { readPreviewChoir } from './admission';
import { readPracticeMember } from './practice-member';

const base = '/choirs/:choirId/:exerciseType{sight-singing|rhythm}/questions';
const exerciseType = (value: string): PracticeQuestionType => value === 'rhythm' ? 'rhythm' : 'sight-singing';
const publishPermission = 'manageExercises' as const;
const activeDrive = 'EXISTS (SELECT 1 FROM choirs WHERE id = ? AND is_preview_entry = 0 AND purged_at IS NULL)';
const librarySource = `FROM score_attachments a JOIN scores s ON s.id = a.score_id AND s.choir_id = a.choir_id
  JOIN score_attachment_files f ON f.id = a.current_file_id AND f.attachment_id = a.id AND f.state = 'ready' AND f.purged_at IS NULL
  WHERE a.choir_id = ? AND a.score_id = ? AND a.id = ? AND a.revision = ? AND a.kind = 'musicxml'
  AND a.trashed_at IS NULL AND a.purged_at IS NULL AND s.trashed_at IS NULL AND s.purged_at IS NULL AND s.current_version_id IS NOT NULL`;
const columns = `piece AS pieceJson, id, title, score_id AS scoreId, attachment_id AS attachmentId, attachment_revision AS revision, first_visit AS first, last_visit AS last,
  version, write_id AS writeId, exercise_type AS exerciseType, publication, publisher_membership_id AS publisherMembershipId, publisher_name AS publisherName`;
const questionTables = `FROM sight_singing_questions q JOIN sight_singing_question_versions v
    ON v.choir_id = q.choir_id AND v.question_id = q.id AND v.version = q.version
  JOIN sight_singing_score_snapshots snapshot ON snapshot.choir_id = v.choir_id AND snapshot.id = v.snapshot_id`;
const questionSelection = `SELECT q.piece AS pieceJson,
  (SELECT file_name FROM scores WHERE choir_id = q.choir_id AND id = q.score_id AND purged_at IS NULL AND trashed_at IS NULL) AS pdfName, v.singing_parts AS manifestJson, snapshot.object_key AS snapshotKey, q.id, q.title, q.score_id AS scoreId, q.attachment_id AS attachmentId, q.attachment_revision AS revision,
  q.first_visit AS first, q.last_visit AS last, v.first_beat AS firstBeat, v.last_beat AS lastBeat, q.version, snapshot.name AS snapshotName,
  v.snapshot_id AS snapshotId, v.fingerprint, q.write_id AS writeId,
  q.exercise_type AS exerciseType, q.publication, q.publisher_membership_id AS publisherMembershipId, q.publisher_name AS publisherName
  ${questionTables}`;

type Source = { kind: 'library'; scoreId: string; attachmentId: string; revision: number }
  | { kind: 'reuse' }
  | { kind: 'upload'; file: File };
type Publication = CatalogFields & { title: string; first: number; last: number; expectedVersion: number | null; expectedEditToken?: string;
  publication?: QuestionPublication; source: Source } & QuestionBeats;
type QuestionRow = Omit<PublishedQuestion, 'snapshot' | 'publisher' | 'canEdit' | 'exerciseType' | keyof QuestionBeats> & QuestionBeats & {
  pdfName?: string | null; pieceJson: string | null; manifestJson: string | null; snapshotKey: string;
  snapshotName: string | null; snapshotId: string | null; fingerprint: string | null; writeId: string | null;
  exerciseType: PracticeQuestionType; publication: QuestionPublication; publisherMembershipId: string | null; publisherName: string | null;
};

const actorFor = (member: Awaited<ReturnType<typeof readPracticeMember>>) => ({
  id: member.id, canPublishOfficial: member.isOwner || !!member.manage_exercises,
});
type Actor = ReturnType<typeof actorFor>;
const canEdit = (row: Pick<QuestionRow, 'publication' | 'publisherMembershipId'>, actor: Actor) => row.publication === 'official'
  ? actor.canPublishOfficial : row.publisherMembershipId === actor.id;

// Legacy rows use the same source identity as questionPiece. Explicit null stays unfiled.
function derivedPiece(row: QuestionRow) {
  const piece = libraryPiece(row.scoreId, row.attachmentId, row.snapshotName!);
  if (piece && row.exerciseType === 'rhythm' && row.pdfName) piece.name = scoreDisplayName(row.pdfName);
  return piece;
}

function singingParts(json: string) {
  const { restricted, parts } = JSON.parse(json) as SingingManifest;
  return { restricted, parts };
}

function serialize({ snapshotName, writeId, ...row }: QuestionRow, actor: Actor) {
  if (!snapshotName || !writeId) throw new Error('published_question_snapshot_missing');
  const { id, title, scoreId, attachmentId, revision, first, last, firstBeat, lastBeat, version } = row;
  const publisher = row.publication === 'official' ? { kind: 'official' }
    : { kind: 'member', name: row.publisherName ?? '', own: row.publisherMembershipId === actor.id };
  return { id, title, scoreId, attachmentId, revision, first, last, version,
    ...(row.pieceJson ? { piece: JSON.parse(row.pieceJson) }
      : row.exerciseType === 'rhythm' && row.pdfName && { piece: derivedPiece({ ...row, snapshotName, writeId }) }),
    ...(row.manifestJson && { singing: singingParts(row.manifestJson) }),
    ...(row.exerciseType === 'rhythm' && { exerciseType: row.exerciseType }),
    ...(firstBeat != null && { firstBeat }), ...(lastBeat != null && { lastBeat }),
    snapshot: { name: snapshotName, editToken: writeId }, publisher, canEdit: canEdit(row, actor) };
}

function boundedRequest(request: Request, maximum: number) {
  const declared = Number(request.headers.get('content-length'));
  if (declared > maximum) throw new AttachmentError('attachment_too_large', 413);
  if (!request.body) return null;
  let size = 0;
  const limited = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > maximum) {
        throw new AttachmentError('attachment_too_large', 413);
      }
      controller.enqueue(chunk);
    },
  }));
  const body = new Response(limited, { headers: { 'content-type': request.headers.get('content-type') ?? '' } });
  const malformed = () => {
    if (size > maximum) throw new AttachmentError('attachment_too_large', 413);
    return null;
  };
  return { body, malformed };
}

async function readPublication(request: Request): Promise<Publication | null> {
  const upload = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() === 'multipart/form-data';
  const metadataLimit = 16 * 1024;
  const bounded = boundedRequest(request, upload ? SIGHT_SINGING_SCORE_MAX_BYTES + metadataLimit : metadataLimit);
  if (!bounded) return null;
  const { body, malformed } = bounded;
  if (upload) {
    const data = await body.formData().catch(malformed);
    const fields = data?.get('fields'), file = data?.get('file');
    if (typeof fields !== 'string' || fields.length > metadataLimit || !(file instanceof File)) return null;
    let json: unknown;
    try { json = JSON.parse(fields); } catch { return null; }
    const input = uploadQuestionSchema.safeParse(json);
    return input.success ? { ...input.data, source: { kind: 'upload', file } } : null;
  }
  const json = await body.json().catch(malformed);
  const reuse = reuseQuestionSnapshotSchema.safeParse(json);
  if (reuse.success) return { ...reuse.data, source: { kind: 'reuse' } };
  const library = publishQuestionSchema.safeParse(json);
  if (!library.success) return null;
  const { scoreId, attachmentId, revision, ...fields } = library.data;
  return { ...fields, source: { kind: 'library', scoreId, attachmentId, revision } };
}

const readCurrent = (db: D1Database, choirId: string, questionId: string, kind: PracticeQuestionType) =>
  db.prepare(`${questionSelection} WHERE q.choir_id = ? AND q.id = ? AND q.exercise_type = ?`)
    .bind(choirId, questionId, kind).first<QuestionRow>();

const scoreFormat = (file: File) => {
  const name = attachmentNameSchema.safeParse(file.name);
  if (!name.success) throw new AttachmentError('attachment_type_unsupported', 415);
  const format = attachmentFormat(name.data);
  if (!format || format.kind !== 'musicxml') throw new AttachmentError('attachment_type_unsupported', 415);
  if (file.size === 0 || file.size > SIGHT_SINGING_SCORE_MAX_BYTES) throw new AttachmentError('attachment_too_large', 413);
  return { name: name.data, contentType: format.contentType };
};

async function initializeSource(context: Context<AppEnvironment>, choirId: string, input: Publication) {
  const { source, title, first, last } = input;
  let upload: { name: string; contentType: string; bytes: ArrayBuffer } | undefined;
  let provenance: unknown;
  if (source.kind === 'upload') {
    const format = scoreFormat(source.file);
    const bytes = await source.file.arrayBuffer();
    try { validateMusicXmlSource(new Uint8Array(bytes)); }
    catch { throw new AttachmentError('invalid_musicxml', 422); }
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
    upload = { ...format, bytes };
    provenance = ['upload', format.name, hash];
  } else if (source.kind === 'library') {
    provenance = ['library', source.scoreId, source.attachmentId, source.revision];
  } else provenance = ['reuse', input.expectedVersion];
  const beats = input.firstBeat != null || input.lastBeat != null ? [input.firstBeat ?? null, input.lastBeat ?? null] : [];
  const fingerprint = JSON.stringify([title, first, last, input.expectedEditToken ?? null, provenance, ...beats,
    ...(input.tracks || input.destination !== undefined ? [input.tracks, input.destination] : []),
    ...(input.tags ? [input.tags] : [])]);
  return {
    fingerprint,
    load: async () => {
      if (upload) return { ...upload, objectKey: null };
      if (source.kind !== 'library') return null;
      const row = await context.env.DB.prepare(`SELECT a.name, f.content_type AS contentType, f.object_key AS objectKey, f.size_bytes AS sizeBytes ${librarySource}`)
        .bind(choirId, source.scoreId, source.attachmentId, source.revision)
        .first<{ name: string; contentType: string; objectKey: string; sizeBytes: number }>();
      if (!row) return null;
      const object = await context.env.SCORES_BUCKET.get(row.objectKey);
      if (!object || object.size !== row.sizeBytes || object.size <= 0 || object.size > SIGHT_SINGING_SCORE_MAX_BYTES) {
        await object?.body.cancel().catch(() => undefined);
        return null;
      }
      return { name: row.name, contentType: row.contentType, bytes: await object.arrayBuffer(), objectKey: row.objectKey };
    },
  };
}

async function removeAbandonedSnapshot(db: D1Database, snapshot: { id: string; key: string; platformBytes: number }, choirId: string) {
  const unreferenced = 'NOT EXISTS (SELECT 1 FROM sight_singing_question_versions WHERE choir_id = ? AND snapshot_id = ?)';
  await db.batch([
    // Rotate the cleanup identity in case its worker ran before a late R2 write.
    db.prepare(`INSERT INTO score_object_deletions(id, object_key, platform_bytes) SELECT ?, ?, ? WHERE ${unreferenced}
      ON CONFLICT(object_key) DO UPDATE SET id = excluded.id, platform_bytes = MAX(platform_bytes, excluded.platform_bytes)`)
      .bind(crypto.randomUUID(), snapshot.key, snapshot.platformBytes, choirId, snapshot.id),
    db.prepare(`DELETE FROM sight_singing_score_snapshots WHERE choir_id = ? AND id = ? AND ${unreferenced}`)
      .bind(choirId, snapshot.id, choirId, snapshot.id),
  ]);
}

export const sightSingingRoutes = new Hono<AppEnvironment>();
sightSingingRoutes.use(base, async (context, next) => { context.header('Cache-Control', 'no-store'); await next(); });
sightSingingRoutes.use(`${base}/*`, async (context, next) => { context.header('Cache-Control', 'no-store'); await next(); });

// Only a deliberate publication of the current snapshot in the open sample drive.
// Renames (including bulk piece edits) rotate write_id without changing the
// version or snapshot. Only the exact write approved for publication can resurface.
function isPublicWrite(row: QuestionRow) {
  return row.publication === 'official' && !!row.writeId &&
    JSON.parse(row.manifestJson ?? 'null')?.publicWriteId === row.writeId;
}

const publicSelection = `JOIN choirs c ON q.choir_id = c.id
  WHERE c.is_preview_entry = 1 AND c.guest_admission_mode = 'open' AND c.purged_at IS NULL
    AND q.publication = 'official' AND q.exercise_type = 'sight-singing' AND snapshot.etag IS NOT NULL
    AND json_extract(v.singing_parts, '$.publicWriteId') = q.write_id`;
const publicPath = '/guest/sight-singing/questions';

sightSingingRoutes.get(publicPath, async context => {
  context.header('Cache-Control', 'no-store');
  const db = context.env.DB;
  const principal = await resolveContextPrincipal(context);
  const owner = principal?.kind === 'user' && principal.userId === context.req.header('x-same-page-owner-user-id') ? await db.prepare(`SELECT c.id AS choirId, m.id AS membershipId FROM choirs c
    JOIN membership_capabilities m ON m.id = c.owner_membership_id AND m.choir_id = c.id
    WHERE c.is_preview_entry = 1 AND c.guest_admission_mode = 'open' AND c.purged_at IS NULL AND m.user_id = ?`)
    .bind(principal.userId).first<{ choirId: string; membershipId: string }>() : null;
  const rows = await db.prepare(`${questionSelection} ${publicSelection}
    ${owner ? 'AND c.id = ? AND c.owner_membership_id = ?' : ''} ORDER BY q.title, q.id`)
    .bind(...(owner ? [owner.choirId, owner.membershipId] : [])).all<QuestionRow>();
  if (owner) return context.json({ choirId: owner.choirId, questions: rows.results.map(row =>
    serialize(row, { id: owner.membershipId, canPublishOfficial: true })) });
  return context.json({ questions: rows.results.map(row => ({
    id: row.id, title: row.title, version: row.version, first: row.first, last: row.last,
    ...(row.firstBeat != null && { firstBeat: row.firstBeat }), ...(row.lastBeat != null && { lastBeat: row.lastBeat }),
    piece: row.pieceJson ? JSON.parse(row.pieceJson) : null, singing: singingParts(row.manifestJson!),
  })) });
});

sightSingingRoutes.on(['GET', 'HEAD'], publicPath + '/:id/score', async context => {
  context.header('Cache-Control', 'no-store');
  const version = z.coerce.number().int().positive().safeParse(context.req.query('version'));
  if (!version.success) return context.json({ error: 'invalid_question' }, 400);
  const row = await context.env.DB.prepare(`SELECT snapshot.object_key AS objectKey, snapshot.size_bytes AS sizeBytes, snapshot.etag
    ${questionTables} ${publicSelection} AND q.id = ? AND q.version = ?`).bind(context.req.param('id'), version.data)
    .first<{ objectKey: string; sizeBytes: number; etag: string }>();
  if (!row) return context.json({ error: 'question_score_not_found' }, 404);
  return serveStoredFile(context, { ...row, contentType: 'application/octet-stream',
    headers: { 'Cache-Control': 'no-store', 'Content-Disposition': 'attachment' } });
});

async function questionWriter(context: Context<AppEnvironment>, choirId: string, kind: PracticeQuestionType) {
  if (context.req.query('audience') !== 'public') {
    return { member: await readPracticeMember(context, choirId, 'required'), drive: activeDrive, preview: false };
  }
  const expected = context.req.header('x-same-page-owner-user-id');
  if (!expected || kind !== 'sight-singing' || (await readPreviewChoir(context.env.DB))?.id !== choirId) throw new AuthorizationError();
  const member = await requireDriveOwner(context.env.DB, await resolveContextPrincipal(context), choirId, expected);
  const drive = `EXISTS (SELECT 1 FROM choirs WHERE id = ? AND is_preview_entry = 1 AND guest_admission_mode = 'open'
    AND purged_at IS NULL AND owner_membership_id = ?)`;
  return { member, drive, preview: true };
}

sightSingingRoutes.get(base, async context => {
  const choirId = context.req.param('choirId'), db = context.env.DB;
  const kind = exerciseType(context.req.param('exerciseType'));
  const member = await readPracticeMember(context, choirId, 'optional');
  const actor = actorFor(member);
  const rows = await db.prepare(`${questionSelection} WHERE q.choir_id = ? AND q.exercise_type = ?
    AND EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ?) ORDER BY q.title, q.id`)
    .bind(choirId, kind, member.id).all<QuestionRow>();
  return context.json({ questions: rows.results.map(row => serialize(row, actor)) });
});

sightSingingRoutes.on(['GET', 'HEAD'], `${base}/:id/score`, async context => {
  const choirId = context.req.param('choirId'), db = context.env.DB;
  const kind = exerciseType(context.req.param('exerciseType'));
  const member = await readPracticeMember(context, choirId, 'optional');
  const id = z.uuid().safeParse(context.req.param('id'));
  const version = z.coerce.number().int().positive().optional().safeParse(context.req.query('version'));
  if (!id.success || !version.success) return context.json({ error: 'invalid_question' }, 400);
  const row = await db.prepare(`SELECT snapshot.object_key AS objectKey, snapshot.size_bytes AS sizeBytes, snapshot.content_type AS contentType,
    snapshot.etag, snapshot.name FROM sight_singing_question_versions v JOIN sight_singing_questions q ON q.id = v.question_id AND q.choir_id = v.choir_id
    JOIN sight_singing_score_snapshots snapshot ON snapshot.id = v.snapshot_id AND snapshot.choir_id = v.choir_id
    WHERE v.choir_id = ? AND v.question_id = ? AND q.exercise_type = ? AND v.version = COALESCE(?, q.version) AND snapshot.etag IS NOT NULL
      AND EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ?)`)
    .bind(choirId, id.data, kind, version.data ?? null, member.id)
    .first<{ objectKey: string; sizeBytes: number; contentType: string; etag: string; name: string }>();
  if (!row) return context.json({ error: 'question_score_not_found' }, 404);
  return serveStoredFile(context, { ...row, headers: { 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(row.name).replace(/'/g, '%27')}` } });
});

// One guarded update covers explicit pieces and the implicit library group from 0062.
// Rotate every edit token so stale question edits cannot restore a previous name.
sightSingingRoutes.patch(`${base}/:id/piece`, bodyLimit({ maxSize: 2048 }), async context => {
  const choirId = context.req.param('choirId'), db = context.env.DB;
  const kind = exerciseType(context.req.param('exerciseType'));
  const { member, drive, preview } = await questionWriter(context, choirId, kind);
  if (!actorFor(member).canPublishOfficial) throw new AuthorizationError();
  const id = z.uuid().safeParse(context.req.param('id'));
  const input = z.object({ editToken: z.uuid(), name: z.string().trim().min(1).max(80) }).strict()
    .safeParse(await context.req.json().catch(() => null));
  if (!id.success || !input.success) return context.json({ error: 'invalid_question' }, 400);
  const limited = await limitDriveMutation(context, member.userId, 'publish-sight-singing-question', 30);
  if (limited) return limited;
  const row = await readCurrent(db, choirId, id.data, kind);
  const piece = row && (row.pieceJson ? JSON.parse(row.pieceJson) : derivedPiece(row));
  if (!piece || row?.writeId !== input.data.editToken) return context.json({ error: 'question_conflict' }, 409);
  if (preview && !isPublicWrite(row)) throw new AuthorizationError();
  const writeId = crypto.randomUUID();
  const updates = [db.prepare(`UPDATE sight_singing_questions SET piece = ?, write_id = ?
    WHERE choir_id = ? AND exercise_type = ? AND
      (CASE WHEN piece IS NULL THEN json_array(score_id, attachment_id) ELSE json_extract(piece, '$.id') END) = ?
      AND EXISTS (SELECT 1 FROM sight_singing_questions anchor
        WHERE anchor.choir_id = ? AND anchor.exercise_type = ? AND anchor.id = ? AND anchor.write_id = ?)
      AND ${operationPredicate(publishPermission)} AND ${drive}
      ${preview ? `AND publication = 'official' AND EXISTS (SELECT 1 FROM sight_singing_question_versions v
        WHERE v.choir_id = sight_singing_questions.choir_id AND v.question_id = sight_singing_questions.id
          AND v.version = sight_singing_questions.version AND json_extract(v.singing_parts, '$.publicWriteId') = sight_singing_questions.write_id)` : ''}`)
    .bind(JSON.stringify({ id: piece.id, name: input.data.name }), writeId, choirId, kind, piece.id,
      choirId, kind, id.data, input.data.editToken, member.id, choirId, ...(preview ? [member.id] : []))];
  if (preview) updates.push(db.prepare(`UPDATE sight_singing_question_versions SET singing_parts = json_set(singing_parts,'$.publicWriteId',?)
    WHERE choir_id = ? AND EXISTS (SELECT 1 FROM sight_singing_questions q WHERE q.choir_id = ?
      AND q.id = sight_singing_question_versions.question_id AND q.version = sight_singing_question_versions.version AND q.write_id = ?)`)
    .bind(writeId, choirId, choirId, writeId));
  const [result] = await db.batch(updates);
  return result.meta.changes ? context.body(null, 204) : context.json({ error: 'question_conflict' }, 409);
});

sightSingingRoutes.put(`${base}/:id`, async context => {
  const choirId = context.req.param('choirId'), db = context.env.DB;
  const kind = exerciseType(context.req.param('exerciseType'));
  const { member, drive, preview } = await questionWriter(context, choirId, kind);
  const id = z.uuid().safeParse(context.req.param('id'));
  if (!id.success) return context.json({ error: 'invalid_question' }, 400);
  const limited = await limitDriveMutation(context, member.userId, 'publish-sight-singing-question', 30);
  if (limited) return limited;
  const input = await readPublication(context.req.raw);
  if (!input) return context.json({ error: 'invalid_question' }, 400);

  const { source, title, first, last, expectedVersion, expectedEditToken } = input;
  if (preview && (input.publication !== 'official' || !input.tracks)) {
    return context.json({ error: 'invalid_question' }, 400);
  }
  const actor = actorFor(member);
  const version = (expectedVersion ?? 0) + 1;
  const conflict = () => context.json({ error: 'question_conflict' }, 409);
  const current = await readCurrent(db, choirId, id.data, kind);
  if (preview && current && !isPublicWrite(current)) return conflict();
  // Older clients omit both fields. Reusing the same endpoint preserves its beat.
  const firstBeat = input.firstBeat === undefined && source.kind === 'reuse' && current?.first === first
    ? current.firstBeat ?? null : input.firstBeat ?? null;
  const lastBeat = input.lastBeat === undefined && source.kind === 'reuse' && current?.last === last
    ? current.lastBeat ?? null : input.lastBeat ?? null;
  if (first === last && lastBeat !== null && (firstBeat ?? 1) > lastBeat) return context.json({ error: 'invalid_question' }, 400);
  const publication = current?.publication ?? input.publication ?? 'member';
  if ((current && !canEdit(current, actor)) || (publication === 'official' && !actor.canPublishOfficial)) throw new AuthorizationError();
  if (input.publication && input.publication !== publication) return conflict();
  const { fingerprint, load } = await initializeSource(context, choirId, { ...input, firstBeat, lastBeat });
  if (current?.version === version && current.fingerprint === fingerprint) return context.json({ question: serialize(current, actor) });
  if ((current?.version ?? null) !== expectedVersion) return conflict();
  const memberPermission = 'EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ?)';
  let permission = `${publication === 'official' ? operationPredicate(publishPermission) : memberPermission} AND ${drive}`;
  const permissionValues = [member.id, choirId, ...(preview ? [member.id] : [])];
  const { destination, tracks, tags } = input;
  if (tags && (!tracks || Object.keys(tags).some(key => !tracks.includes(Number(key))))) {
    return context.json({ error: 'invalid_parts' }, 400);
  }
  let pieceJson = current?.pieceJson ?? (preview ? 'null' : null);
  if (destination === null) pieceJson = 'null';
  else if (destination && 'name' in destination) pieceJson = JSON.stringify({ id: crypto.randomUUID(), name: destination.name });
  else if (destination) {
    const target = await readCurrent(db, choirId, destination.questionId, kind);
    if (!target || target.writeId !== destination.editToken || (preview && !isPublicWrite(target))) return conflict();
    pieceJson = target.pieceJson ?? JSON.stringify(derivedPiece(target));
    if (pieceJson === 'null') return conflict();
    permission += ` AND EXISTS (SELECT 1 FROM sight_singing_questions dest
      WHERE dest.choir_id = ? AND dest.id = ? AND dest.write_id = ? AND dest.exercise_type = ?)`;
    permissionValues.push(choirId, destination.questionId, destination.editToken, kind);
  }
  let reuse = source.kind === 'reuse';
  if (current && source.kind === 'library') {
    reuse = current.scoreId === source.scoreId && current.attachmentId === source.attachmentId && current.revision === source.revision;
  }
  if (current && current.writeId !== expectedEditToken && source.kind !== 'reuse') return conflict();
  const candidate = reuse ? null : await load();
  if (!reuse && !candidate) return conflict();
  let original: ArrayBuffer | undefined;
  if (current && (tracks || kind === 'sight-singing' && source.kind === 'upload') &&
      (reuse || source.kind === 'upload' && !current.scoreId)) {
    original = await (await context.env.SCORES_BUCKET.get(current.snapshotKey))?.arrayBuffer();
    if (!original) return conflict();
    if (candidate && original.byteLength === candidate.bytes.byteLength) {
      const previous = new Uint8Array(original);
      reuse = new Uint8Array(candidate.bytes).every((byte, index) => previous[index] === byte);
    }
  }
  const sameVisits = reuse && current && current.first === first && current.last === last;
  let unchanged = sameVisits && (current.firstBeat ?? null) === firstBeat && (current.lastBeat ?? null) === lastBeat;
  const writeId = crypto.randomUUID();
  let manifestJson = current?.manifestJson ?? null;
  if (tracks) {
    const { singingManifest } = await import('./singing-manifest');
    try {
      const analysis = singingManifest((candidate?.bytes ?? original)!, { first, last, firstBeat, lastBeat }, tracks, kind === 'rhythm');
      if (!analysis) return context.json({ error: 'invalid_parts' }, 400);
      if (sameVisits) unchanged = (current.firstBeat ?? 1) === (firstBeat ?? 1)
        && (current.lastBeat ?? analysis.finalBeat) === (lastBeat ?? analysis.finalBeat);
      // Omission preserves a matching track for older editors. An explicit empty map resets all tags.
      const previous: SingingManifest | null = !tags && reuse && manifestJson ? JSON.parse(manifestJson) : null;
      for (const part of analysis.manifest.parts) {
        const tag = tags?.[part.track] ?? previous?.parts.find(item => item.track === part.track && item.name === part.name)?.tag;
        if (tag) part.tag = tag;
      }
      manifestJson = JSON.stringify(preview ? { ...analysis.manifest, publicWriteId: writeId } : analysis.manifest);
    } catch { return context.json({ error: 'invalid_parts' }, 400); }
  } else if (!unchanged) {
    // A legacy editor cannot confirm a restricted selection against a different score.
    const previous: SingingManifest | null = manifestJson ? JSON.parse(manifestJson) : null;
    if (previous?.restricted || previous?.parts.some(part => part.tag)) return conflict();
    manifestJson = null;
  }
  if (unchanged && current) {
    const partsChanged = current.manifestJson !== manifestJson;
    if (!partsChanged && current.title === title && current.pieceJson === pieceJson) {
      return context.json({ question: serialize(current, actor) });
    }
    const updates = [
      db.prepare(`UPDATE sight_singing_questions SET title = ?, piece = ?, write_id = ?
        WHERE choir_id = ? AND id = ? AND exercise_type = ? AND version = ? AND write_id = ? AND ${permission} RETURNING ${columns}`)
        .bind(title, pieceJson, writeId, choirId, id.data, kind, expectedVersion, expectedEditToken ?? null, ...permissionValues),
    ];
    if (partsChanged) {
      updates.push(db.prepare(`UPDATE sight_singing_question_versions SET singing_parts = ?
        WHERE choir_id = ? AND question_id = ? AND version = ? AND EXISTS
        (SELECT 1 FROM sight_singing_questions WHERE choir_id = ? AND id = ? AND write_id = ?)`)
        .bind(manifestJson, choirId, id.data, expectedVersion, choirId, id.data, writeId));
    }
    const [result] = await db.batch<QuestionRow>(updates);
    const renamed = result.results[0];
    return renamed ? context.json({ question: serialize({ ...current, ...renamed, manifestJson }, actor) }) : conflict();
  }
  if (current && current.writeId !== expectedEditToken) return conflict();

  let snapshotId = current?.snapshotId ?? null;
  let snapshotName = current?.snapshotName ?? null;
  const origin = source.kind === 'reuse' ? [current?.scoreId ?? null, current?.attachmentId ?? null, current?.revision ?? null]
    : source.kind === 'library' ? [source.scoreId, source.attachmentId, source.revision] : [null, null, null];
  let sourceKey: string | null = null;
  let reserved: { id: string; key: string; platformBytes: number } | undefined;
  let etag: string | null = null;
  try {
    if (!reuse) {
      if (!candidate) return conflict();
      const snapshot = crypto.randomUUID();
      const key = `choirs/${choirId}/sight-singing/${snapshot}`;
      const reservation = await db.prepare(`INSERT INTO sight_singing_score_snapshots(choir_id, id, object_key, name, size_bytes, content_type, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${permission}
        RETURNING CASE WHEN EXISTS (SELECT 1 FROM choirs WHERE id = ? AND plan = 'free') THEN size_bytes ELSE 0 END AS platformBytes`)
        .bind(choirId, snapshot, key, candidate.name, candidate.bytes.byteLength, candidate.contentType, Date.now(), ...permissionValues, choirId)
        .first<{ platformBytes: number }>();
      if (!reservation) return conflict();
      reserved = { id: snapshot, key, platformBytes: reservation.platformBytes };
      const object = await context.env.SCORES_BUCKET.put(key, candidate.bytes, { httpMetadata: { contentType: candidate.contentType } });
      if (!object) throw new Error('question_score_upload_failed');
      etag = object.httpEtag;
      sourceKey = candidate.objectKey;
      snapshotId = snapshot;
      snapshotName = candidate.name;
    }
    if (!snapshotId || !snapshotName) return conflict();

    const guard = `${permission} AND EXISTS (SELECT 1 FROM sight_singing_score_snapshots WHERE choir_id = ? AND id = ? AND etag IS NOT NULL)
      ${source.kind === 'library' && !reuse ? `AND EXISTS (SELECT 1 ${librarySource} AND f.object_key = ?)` : ''}`;
    const guardValues = [...permissionValues, choirId, snapshotId, ...(source.kind === 'library' && !reuse ? [choirId, source.scoreId, source.attachmentId, source.revision, sourceKey] : [])];
    const fields = [pieceJson, title, ...origin, first, last, version, writeId];
    const update = expectedVersion === null
      ? db.prepare(`INSERT INTO sight_singing_questions(choir_id, id, piece, title, score_id, attachment_id, attachment_revision, first_visit,
          last_visit, version, write_id, exercise_type, publication, publisher_membership_id, publisher_name)
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard} ON CONFLICT(choir_id, id) DO NOTHING RETURNING ${columns}`)
        .bind(choirId, id.data, ...fields, kind, publication, publication === 'member' ? member.id : null,
          publication === 'member' ? member.displayName : null, ...guardValues)
      : db.prepare(`UPDATE sight_singing_questions SET piece = ?, title = ?, score_id = ?, attachment_id = ?, attachment_revision = ?, first_visit = ?, last_visit = ?, version = ?, write_id = ?
          WHERE choir_id = ? AND id = ? AND exercise_type = ? AND version = ? AND write_id = ? AND ${guard} RETURNING ${columns}`)
        .bind(...fields, choirId, id.data, kind, expectedVersion, expectedEditToken, ...guardValues);
    const [question] = (await db.batch<QuestionRow>([
      ...(reserved ? [db.prepare('UPDATE sight_singing_score_snapshots SET etag = ? WHERE choir_id = ? AND id = ? AND etag IS NULL').bind(etag, choirId, reserved.id)] : []),
      update,
      db.prepare(`INSERT INTO sight_singing_question_versions(choir_id, question_id, version, snapshot_id, title, first_visit, last_visit, fingerprint, first_beat, last_beat, singing_parts)
        SELECT choir_id, id, version, ?, title, first_visit, last_visit, ?, ?, ?, ? FROM sight_singing_questions WHERE choir_id = ? AND id = ? AND write_id = ?`)
        .bind(snapshotId, fingerprint, firstBeat, lastBeat, manifestJson, choirId, id.data, writeId),
    ])).at(-2)!.results;
    if (question) {
      reserved = undefined;
      return context.json({ question: serialize({ ...question, firstBeat, lastBeat, snapshotName, manifestJson }, actor) });
    }
    const committed = await readCurrent(db, choirId, id.data, kind);
    return committed?.version === version && committed.publication === publication && canEdit(committed, actor)
      && (!preview || isPublicWrite(committed)) && committed.fingerprint === fingerprint
      ? context.json({ question: serialize(committed, actor) }) : conflict();
  } finally {
    if (reserved) await removeAbandonedSnapshot(db, reserved, choirId).catch(() => undefined);
  }
});

sightSingingRoutes.delete(`${base}/:id`, bodyLimit({ maxSize: 1024 }), async context => {
  const choirId = context.req.param('choirId'), db = context.env.DB;
  const kind = exerciseType(context.req.param('exerciseType'));
  const { member, drive, preview } = await questionWriter(context, choirId, kind);
  const id = z.uuid().safeParse(context.req.param('id'));
  const request = z.object({ editToken: z.uuid() }).strict().safeParse(await context.req.json().catch(() => null));
  if (!id.success || !request.success) return context.json({ error: 'invalid_question' }, 400);
  const current = await readCurrent(db, choirId, id.data, kind);
  if (!current) return context.json({ error: 'question_not_found' }, 404);
  if (preview && !isPublicWrite(current)) throw new AuthorizationError();
  if (!canEdit(current, actorFor(member))) throw new AuthorizationError();
  const limited = await limitDriveMutation(context, member.userId, 'delete-sight-singing-question', 30);
  if (limited) return limited;

  const permission = current.publication === 'official' ? operationPredicate(publishPermission)
    : 'EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ?)';
  const removed = await db.prepare(`DELETE FROM sight_singing_questions
    WHERE choir_id = ? AND id = ? AND exercise_type = ? AND write_id = ? AND publication = ?
      AND (publication = 'official' OR publisher_membership_id = ?) AND ${permission} AND ${drive}
    RETURNING id`)
    .bind(choirId, id.data, kind, request.data.editToken, current.publication, member.id, member.id, choirId, ...(preview ? [member.id] : [])).first();
  if (!removed) return context.json({ error: 'question_conflict' }, 409);
  return context.body(null, 204);
});
