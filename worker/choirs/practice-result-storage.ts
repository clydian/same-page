import { Hono, type Context, type Handler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { rhythmResultSubmissionSchema, rhythmVoiceIdSchema, type PublishedRhythmResult, type RhythmBadge, type RhythmResultSubmission } from '../../src/shared/rhythm-results';
import {
  singingPartName, sightSingingPartIdSchema, sightSingingSpeedSchema, sightSingingVoiceIdSchema, sightSingingVoiceNameSchema, type PublishedSightSingingResult,
  sightSingingResultSubmissionSchema, type SightSingingExtraBadge, type SightSingingResultSubmission, type SightSingingStandingNeighbor,
} from '../../src/shared/sight-singing-results';
import type { PracticeQuestionType } from '../../src/shared/sight-singing';
import { AuthorizationError } from '../auth/authorization';
import { resolveContextPrincipal } from '../auth/context-principal';
import type { AppEnvironment } from '../env';
import { readPermissionMember } from '../permissions/access';
import { limitDriveMutation } from '../security/drive-rate-limit';

export const activeResultActor = `EXISTS (SELECT 1 FROM membership_capabilities actor JOIN choirs drive ON drive.id = actor.choir_id
  WHERE actor.id = ? AND drive.purged_at IS NULL AND drive.is_preview_entry = 0)`;

const resultTables = {
  'sight-singing': { receipt: 'sight_singing_result_receipts', best: 'sight_singing_best_results' },
  rhythm: { receipt: 'rhythm_result_receipts', best: 'rhythm_best_results' },
} satisfies Record<PracticeQuestionType, { receipt: string; best: string }>;

const resultVersion = z.coerce.number().int().positive();
const resultUuid = z.uuid();
const resultReference = z.object({ choirId: z.string().min(1), questionId: resultUuid, resultId: resultUuid, version: resultVersion });
const parseResultReference = (context: Context<AppEnvironment>) =>
  resultReference.safeParse({ ...context.req.param(), version: context.req.query('version') });

export function assertPracticeUser(context: Context<AppEnvironment>, userId: string, mode: 'optional' | 'required') {
  const expected = context.req.header('x-same-page-owner-user-id');
  if ((mode === 'required' || expected) && expected !== userId) throw new AuthorizationError();
}
function readResultMember(context: Context<AppEnvironment>, choirId: string) {
  return resolveContextPrincipal(context).then(principal => readPermissionMember(context.env.DB, principal, choirId));
}
async function readResultWriter(context: Context<AppEnvironment>, choirId: string) {
  const member = await readResultMember(context, choirId);
  assertPracticeUser(context, member.userId, 'required');
  return member;
}
export async function readOrdinaryPracticeMember(context: Context<AppEnvironment>, choirId: string) {
  const principal = await resolveContextPrincipal(context);
  return readPermissionMember(context.env.DB, principal, choirId, { excludePreview: true });
}

type ResultReceiptKey = {
  choirId: string;
  questionId: string;
  version: number;
  membershipId: string;
  resultId: string;
};

type EditionGuard = { sql: string; bindings: readonly (string | number)[] };

function resultEdition(kind: PracticeQuestionType, choirId: string, questionId: string, version: number | null): EditionGuard {
  return {
    sql: `EXISTS (SELECT 1 FROM sight_singing_question_versions edition
      JOIN sight_singing_questions question ON question.choir_id = edition.choir_id AND question.id = edition.question_id
      WHERE edition.choir_id = ? AND edition.question_id = ? AND question.exercise_type = ?${version === null ? '' : ' AND edition.version = ?'})`,
    bindings: version === null ? [choirId, questionId, kind] : [choirId, questionId, kind, version],
  };
}

type EditionAccess = { active: number; available: number };

function resultEditionAccess(db: D1Database, membershipId: string, edition: EditionGuard) {
  return db.prepare(`SELECT ${activeResultActor} AS active, ${edition.sql} AS available`)
    .bind(membershipId, ...edition.bindings);
}

function editionAvailable(row: EditionAccess | null | undefined) {
  if (!row?.active) throw new AuthorizationError();
  return row.available === 1;
}

async function hasResultEdition(db: D1Database, membershipId: string, edition: EditionGuard) {
  return editionAvailable(await resultEditionAccess(db, membershipId, edition).first<EditionAccess>());
}

const numericSpeed = z.coerce.number().pipe(sightSingingSpeedSchema);
const rhythmSpeed = z.union([z.literal('all'), numericSpeed]).optional();
const singingSpeed = numericSpeed.optional();

type RhythmRow = Omit<PublishedRhythmResult, 'own' | 'rhythmBadge'> & { own: number; rhythmBadge: RhythmBadge | null };
type SingingRow = Omit<PublishedSightSingingResult, 'own' | 'perfect' | 'writtenOctave' | 'badge'> & {
  own: number; perfect: number; writtenOctave: number; badge: SightSingingExtraBadge | null;
};

function readResultListing(kind: PracticeQuestionType) {
  const rhythm = kind === 'rhythm';
  const overallScope = z.object({ questionId: resultUuid, version: resultVersion.optional(),
    voiceId: rhythmVoiceIdSchema.optional(), voice: sightSingingVoiceNameSchema.optional() });
  const scope = rhythm
    ? z.object({ questionId: resultUuid, version: resultVersion, voiceId: rhythmVoiceIdSchema })
    : z.object({ questionId: resultUuid, version: resultVersion.optional(), voiceId: sightSingingVoiceIdSchema.optional(),
      voice: sightSingingVoiceNameSchema.optional(), partId: sightSingingPartIdSchema.optional(),
      partName: sightSingingVoiceNameSchema.optional() });
  return async (context: Context<AppEnvironment>) => {
    const { choirId, questionId } = context.req.param(), db = context.env.DB;
    const member = await readResultMember(context, choirId);
    assertPracticeUser(context, member.userId, 'optional');
    const overall = rhythm && context.req.query('scope') === 'overall';
    const query = (overall ? overallScope : scope).safeParse({ questionId, version: context.req.query('version'),
      voiceId: context.req.query('voiceId'), voice: context.req.query('voice'),
      partId: context.req.query('partId'), partName: context.req.query('partName') });
    if (!query.success) return context.json({ error: 'invalid_question_version' }, 400);
    const speed = (rhythm ? rhythmSpeed : singingSpeed).safeParse(context.req.query('speed'));
    if (!speed.success) return context.json({ error: 'invalid_speed' }, 400);
    // Old rhythm clients expect only 1×. Singing defaults to all speeds and editions.
    const rate = speed.data === 'all' ? null : speed.data ?? (rhythm && !overall ? 1 : null);
    const requested = query.data.version ?? null;
    const voiceId = query.data.voiceId ?? null;
    const name = 'voice' in query.data ? query.data.voice ?? null : null;
    const partId = 'partId' in query.data ? query.data.partId : undefined;
    const partName = 'partName' in query.data ? query.data.partName : undefined;
    const source = rhythm ? {
      table: 'rhythm_rankable_results',
      badges: 'result.rhythm_badge AS rhythmBadge',
      filter: '(? IS NULL OR version = ?) AND (? IS NULL OR voice_id = ?) AND (? IS NULL OR voice_name = ?)',
      bindings: [requested, requested, voiceId, voiceId, name, name],
    } : {
      table: 'sight_singing_best_results',
      badges: 'result.perfect, result.written_octave AS writtenOctave, result.badge',
      filter: `(? IS NULL OR version = ?) AND (? IS NULL OR voice_name = ?) AND (? IS NULL OR voice_id = ?)
        AND (? IS NULL OR voice_id GLOB ?) AND (? IS NULL OR instr(voice_name, ?) = 1)`,
      bindings: [requested, requested, name, name, voiceId, voiceId,
        partId ?? null, partId ? `${partId}:*` : null, partName ?? null, partName ?? null],
    };
    const scores = db.prepare(`WITH bests AS (
      SELECT result.*, ROW_NUMBER() OVER (
        PARTITION BY membership_id${partName ? ', voice_name' : ''} ORDER BY score_hundredths DESC, achieved_order
      ) AS best
      FROM ${source.table} result
      WHERE choir_id = ? AND question_id = ? AND ${source.filter} AND (? IS NULL OR speed = ?)
    )
    SELECT result.id, result.question_id AS questionId, result.version, result.score_hundredths / 100.0 AS score, result.speed,
      ${partName ? 'result.membership_id AS memberKey,' : ''}
      result.voice_id AS voiceId, result.voice_name AS voiceName, ${source.badges},
      singer.display_name AS displayName, result.membership_id = ? AS own
    FROM bests result JOIN membership_capabilities singer
      ON singer.id = result.membership_id AND singer.choir_id = result.choir_id
    WHERE result.best = 1 AND ${activeResultActor}
    ORDER BY result.score_hundredths DESC, result.achieved_order`)
      .bind(choirId, questionId, ...source.bindings, rate, rate, member.id, member.id);
    const facets = rhythm && !overall ? [] : [db.prepare(`SELECT DISTINCT result.voice_name AS voice
      FROM ${source.table} result JOIN membership_capabilities singer
      ON singer.id = result.membership_id AND singer.choir_id = result.choir_id
      WHERE result.choir_id = ? AND result.question_id = ? AND ${activeResultActor} ORDER BY voice`)
      .bind(choirId, questionId, member.id)];
    // Question deletion and membership changes must be read in the same snapshot as scores.
    const edition = resultEdition(kind, choirId, questionId, requested);
    const [access, listing, metadata] = await db.batch([resultEditionAccess(db, member.id, edition), scores, ...facets]);
    if (!editionAvailable(access.results[0] as EditionAccess | undefined)) return context.json({ error: 'question_version_not_found' }, 404);
    const includeBadges = context.req.query('badges') === '1';
    const voices = metadata ? (metadata.results as { voice: string }[]).map(row => row.voice) : [];
    if (rhythm) {
      const results = (listing.results as RhythmRow[]).map(({ own, rhythmBadge, ...row }) =>
        ({ ...row, own: own === 1, ...(includeBadges && rhythmBadge && { rhythmBadge }) }));
      return context.json({ results, voices, speed: speed.data });
    }
    // Across editions a part can change track. Keep the first (best) matching label per singer.
    const seen = new Set<string>();
    const rows = listing.results as (SingingRow & { memberKey?: string })[];
    const results = rows.flatMap(({ memberKey, own, perfect, writtenOctave, badge, ...row }) => {
      if (partName && memberKey) {
        if (singingPartName(row.voiceName) !== partName || seen.has(memberKey)) return [];
        seen.add(memberKey);
      }
      return { ...row, own: own === 1, ...resultBadges(perfect, writtenOctave, includeBadges ? badge : undefined) };
    });
    return context.json({ results, voices, partId, partName, ...(voiceId && { voiceId }) });
  };
}

export function practiceResultRoutes(kind: PracticeQuestionType, leaderboard: Handler<AppEnvironment>) {
  const routes = new Hono<AppEnvironment>();
  const base = `/choirs/:choirId/${kind}`;
  const path = `${base}/questions/:questionId/results`;
  routes.use(path, async (context, next) => { context.header('Cache-Control', 'no-store'); await next(); });
  routes.get(`${base}/leaderboard`, leaderboard);
  routes.get(path, readResultListing(kind));
  routes.post(path, bodyLimit({ maxSize: 4096 }), publishPracticeResult(kind));
  routes.get(`${path}/:resultId`, readResultReceipt(kind));
  routes.delete(`${path}/:resultId`, withdrawPracticeResult(kind));
  return routes;
}

function readResultReceipt(kind: PracticeQuestionType) {
  return async (context: Context<AppEnvironment>) => {
    context.header('Cache-Control', 'no-store');
    const reference = parseResultReference(context);
    if (!reference.success) return context.json({ error: 'invalid_result' }, 400);
    const { choirId, questionId, resultId, version } = reference.data, db = context.env.DB;
    const member = await readResultWriter(context, choirId);
    const row = await db.prepare(`SELECT ${activeResultActor} AS active, EXISTS (SELECT 1 FROM ${resultTables[kind].receipt}
      WHERE choir_id = ? AND question_id = ? AND version = ? AND membership_id = ? AND id = ?) AS saved`)
      .bind(member.id, choirId, questionId, version, member.id, resultId).first<{ active: number; saved: number }>();
    if (!row?.active) throw new AuthorizationError();
    return row.saved === 1 ? context.body(null, 204) : context.json({ error: 'result_receipt_not_found' }, 404);
  };
}

function withdrawPracticeResult(kind: PracticeQuestionType) {
  return async (context: Context<AppEnvironment>) => {
    const { choirId: driveId } = context.req.param();
    const member = await readResultWriter(context, driveId);
    const reference = parseResultReference(context);
    if (!reference.success) return context.json({ error: 'invalid_result' }, 400);
    const { choirId, questionId, resultId, version } = reference.data;
    const edition = resultEdition(kind, choirId, questionId, version);
    const db = context.env.DB;
    const removeFrom = (table: string) => db.prepare(`DELETE FROM ${table}
      WHERE choir_id = ? AND question_id = ? AND version = ? AND id = ? AND membership_id = ?
      AND ${activeResultActor} AND ${edition.sql}`)
      .bind(choirId, questionId, version, resultId, member.id, member.id, ...edition.bindings);
    const standard = removeFrom(resultTables[kind].best);
    if (kind === 'rhythm') await db.batch([standard, removeFrom('rhythm_speed_best_results')]);
    else await standard.run();
    return context.body(null, 204, { 'Cache-Control': 'no-store' });
  };
}

async function prepareResultReceipt(
  db: D1Database, kind: PracticeQuestionType, key: ResultReceiptKey,
  fields: readonly (string | number | boolean)[], edition: EditionGuard,
) {
  const { choirId, questionId, version, membershipId, resultId } = key;
  const table = resultTables[kind].receipt;
  // Stored receipts must still match the original ordered tuple on retry.
  const bytes = new TextEncoder().encode(JSON.stringify([version, ...fields]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const claim = crypto.randomUUID();
  const identity = [choirId, questionId, resultId];
  // Withdrawal keeps the receipt, so a retry cannot republish the old take.
  const insert = db.prepare(`INSERT INTO ${table}(choir_id, question_id, version, membership_id, id, fingerprint, claim)
    SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${activeResultActor} AND ${edition.sql}
    ON CONFLICT(choir_id, question_id, id) DO NOTHING`)
    .bind(choirId, questionId, version, membershipId, resultId, fingerprint, claim, membershipId, ...edition.bindings);
  const receipt = `FROM ${table} WHERE choir_id = ? AND question_id = ? AND id = ?`;

  return {
    insert,
    // Only the request which inserted the receipt may promote the take.
    promotion: { sql: `${receipt} AND claim = ?`, bindings: [...identity, claim] },
    verified: {
      sql: `EXISTS (SELECT 1 ${receipt} AND membership_id = ? AND fingerprint = ? AND ${activeResultActor})`,
      bindings: [...identity, membershipId, fingerprint, membershipId],
    },
  };
}

type ResultSubmission = (RhythmResultSubmission & { kind: 'rhythm' }) |
  (SightSingingResultSubmission & { kind: 'sight-singing' });

function parseResultSubmission(kind: PracticeQuestionType, raw: unknown): ResultSubmission | undefined {
  if (kind === 'rhythm') {
    const parsed = rhythmResultSubmissionSchema.safeParse(raw);
    if (parsed.success) return { ...parsed.data, kind };
  } else {
    const parsed = sightSingingResultSubmissionSchema.safeParse(raw);
    if (parsed.success) return { ...parsed.data, kind };
  }
}

function resultReceiptFields(submission: ResultSubmission) {
  const { score, voiceId, voiceName, speed } = submission;
  if (submission.kind === 'rhythm') {
    const { delay, rhythmBadge } = submission;
    return [score, voiceId, voiceName, delay, ...(rhythmBadge ? [rhythmBadge] : []), ...(speed === 1 ? [] : [speed])];
  }
  const { perfect, writtenOctave, badge } = submission;
  return [score, voiceId, voiceName, speed, perfect, writtenOctave, ...(badge === undefined ? [] : [badge])];
}

type ResultReceipt = Awaited<ReturnType<typeof prepareResultReceipt>>;
type PublicationQueries = { promote: D1PreparedStatement; verify: D1PreparedStatement; rank?: D1PreparedStatement };

function rhythmPublication(db: D1Database, submission: RhythmResultSubmission, { promotion, verified }: ResultReceipt): PublicationQueries {
  const { score, voiceId, voiceName, speed, rhythmBadge } = submission;
  const standard = speed === 1;
  const table = standard ? 'rhythm_best_results' : 'rhythm_speed_best_results';
  const speedColumn = standard ? '' : ', speed';
  const promote = db.prepare(`INSERT INTO ${table}(choir_id, question_id, version, membership_id, id, voice_id, voice_name, score_hundredths, rhythm_badge, achieved_order${speedColumn})
    SELECT choir_id, question_id, version, membership_id, id, ?, ?, ?, ?, sequence${standard ? '' : ', ?'}
    ${promotion.sql}
    ON CONFLICT(choir_id, question_id, version, voice_id, membership_id${speedColumn}) DO UPDATE SET
      id = excluded.id, voice_name = excluded.voice_name, score_hundredths = excluded.score_hundredths,
      rhythm_badge = excluded.rhythm_badge, achieved_order = excluded.achieved_order
    WHERE excluded.score_hundredths > ${table}.score_hundredths`)
    .bind(voiceId, voiceName, Math.round(score * 100), rhythmBadge ?? null, ...(standard ? [] : [speed]), ...promotion.bindings);
  const verify = db.prepare(`SELECT 1 WHERE ${verified.sql}`).bind(...verified.bindings);
  return { promote, verify };
}

function sightSingingPublication(db: D1Database, submission: SightSingingResultSubmission, key: ResultReceiptKey,
  { promotion, verified }: ResultReceipt): PublicationQueries {
  const { choirId, questionId, version, membershipId, resultId } = key;
  const { score, voiceId, voiceName, speed, perfect, writtenOctave, badge } = submission;
  const hundredths = Math.round(score * 100);
  const promote = db.prepare(`INSERT INTO sight_singing_best_results
      (choir_id, question_id, version, membership_id, id, score_hundredths, voice_id, voice_name, speed, perfect, written_octave, badge, achieved_order)
    SELECT choir_id, question_id, version, membership_id, id, ?, ?, ?, ?, ?, ?, ?, sequence
    ${promotion.sql}
    ON CONFLICT(choir_id, question_id, version, membership_id, voice_id, speed) DO UPDATE SET id = excluded.id,
      score_hundredths = excluded.score_hundredths, voice_name = excluded.voice_name,
      perfect = excluded.perfect, written_octave = excluded.written_octave, badge = excluded.badge, achieved_order = excluded.achieved_order
    WHERE excluded.score_hundredths > sight_singing_best_results.score_hundredths`)
    .bind(hundredths, voiceId, voiceName, speed, Number(perfect), Number(writtenOctave), badge ?? null, ...promotion.bindings);
  const verify = db.prepare(`SELECT singer.display_name AS displayName, EXISTS (
      SELECT 1 FROM sight_singing_best_results WHERE choir_id = ? AND question_id = ?
        AND version = ? AND membership_id = ? AND id = ?
    ) AS published
    FROM membership_capabilities singer WHERE singer.id = ? AND ${verified.sql}`)
    .bind(choirId, questionId, version, membershipId, resultId, membershipId, ...verified.bindings);
  // Use the same best-per-member scope as the question card, before promoting this take.
  const rank = db.prepare(`WITH personal_bests AS (
      SELECT result.id, result.membership_id, singer.display_name, result.achieved_order, result.score_hundredths AS hundredths,
        ROW_NUMBER() OVER (PARTITION BY result.membership_id ORDER BY result.score_hundredths DESC, result.achieved_order) AS best
      FROM sight_singing_best_results result
      JOIN membership_capabilities singer ON singer.id = result.membership_id AND singer.choir_id = result.choir_id
      WHERE result.choir_id = ? AND result.question_id = ?
    ), previous AS (
      SELECT hundredths FROM personal_bests WHERE membership_id = ? AND best = 1
    ), others AS (
      SELECT id, display_name, hundredths,
        ROW_NUMBER() OVER (ORDER BY hundredths DESC, achieved_order) AS position,
        RANK() OVER (ORDER BY hundredths DESC) AS place,
        COUNT(*) OVER (PARTITION BY hundredths) > 1 AS tied
      FROM personal_bests WHERE membership_id <> ? AND best = 1
    ), standing AS (
      SELECT 1 + COUNT(CASE WHEN hundredths > ? THEN 1 END) AS place,
        EXISTS (SELECT 1 FROM others WHERE hundredths = ?) AS tied,
        1 + COUNT(*) AS participants,
        1 + COUNT(CASE WHEN hundredths > (SELECT hundredths FROM previous) THEN 1 END) AS previousPlace,
        (SELECT hundredths FROM previous) AS previousHundredths FROM others
    )
    SELECT standing.*, (SELECT json_group_array(json_object('id', id, 'displayName', display_name,
      'score', hundredths / 100.0, 'position', position, 'place', place, 'tied', tied)) FROM (
        SELECT * FROM others
        WHERE position BETWEEN standing.place - 2 AND standing.place + 1
          OR (standing.previousPlace > standing.place AND position BETWEEN standing.previousPlace - 2 AND standing.previousPlace + 1)
        ORDER BY position
      )) AS nearby FROM standing`)
    .bind(choirId, questionId, membershipId, membershipId, hundredths, hundredths);
  return { promote, verify, rank };
}

type StandingRow = { place: number; tied: number; participants: number; previousPlace: number; previousHundredths: number | null; nearby: string };
type SightSingingVerification = { displayName: string; published: number };

export function resultBadges(perfect: number | boolean, writtenOctave: number | boolean, badge?: SightSingingExtraBadge | null) {
  return { ...(perfect && { perfect: true as const }), ...(writtenOctave && { writtenOctave: true as const }), ...(badge && { badge }) };
}

function sightSingingPublicationResponse(context: Context<AppEnvironment>, submission: SightSingingResultSubmission,
  questionId: string, row: SightSingingVerification, rankRow: StandingRow) {
  const { id, version, score, voiceId, voiceName, speed, perfect, writtenOctave, badge } = submission;
  const standing = {
    place: rankRow.place, tied: rankRow.tied === 1, participants: rankRow.participants,
    ...(rankRow.previousHundredths !== null && { previous: { place: rankRow.previousPlace, score: rankRow.previousHundredths / 100 } }),
    nearby: (JSON.parse(rankRow.nearby) as (Omit<SightSingingStandingNeighbor, 'tied'> & { tied: number })[])
      .map(row => ({ ...row, tied: row.tied === 1 })),
  };
  return context.json({ result: { id, version, score, voiceId, voiceName,
    speed, questionId, displayName: row.displayName, own: true, ...resultBadges(perfect, writtenOctave, badge) },
    published: row.published === 1, standing });
}

function publishPracticeResult(kind: PracticeQuestionType) {
  return async (context: Context<AppEnvironment>) => {
    const { choirId, questionId } = context.req.param(), db = context.env.DB;
    const member = await readResultWriter(context, choirId);
    const submission = parseResultSubmission(kind, await context.req.json().catch(() => null));
    if (!resultUuid.safeParse(questionId).success || !submission) return context.json({ error: 'invalid_result' }, 400);
    const key = { choirId, questionId, version: submission.version, membershipId: member.id, resultId: submission.id };
    const edition = resultEdition(kind, choirId, questionId, key.version);
    if (!await hasResultEdition(db, member.id, edition)) return context.json({ error: 'question_version_not_found' }, 404);
    const limited = await limitDriveMutation(context, member.userId, `publish-${kind}-result`, 30);
    if (limited) return limited;

    // Gate only new claims. Existing receipts remain verifiable after a part is removed.
    const claim = {
      sql: `${edition.sql} AND EXISTS (SELECT 1 FROM sight_singing_question_versions v
        WHERE v.choir_id = ? AND v.question_id = ? AND v.version = ? AND (v.singing_parts IS NULL OR EXISTS (
          SELECT 1 FROM json_each(v.singing_parts, '$.parts') part, json_each(part.value, '$.voices') lane WHERE lane.value = ?)))`,
      bindings: [...edition.bindings, choirId, questionId, key.version, submission.voiceId],
    };
    const receipt = await prepareResultReceipt(db, kind, key, resultReceiptFields(submission), claim);
    const { promote, verify, rank } = submission.kind === 'rhythm' ? rhythmPublication(db, submission, receipt)
      : sightSingingPublication(db, submission, key, receipt);
    // Read the old standing first when needed. Receipt, promotion and verification must commit together.
    const writes = [receipt.insert, promote, verify];
    const results = await db.batch(rank ? [rank, ...writes] : writes);
    const confirmation = results.at(-1)?.results[0];
    if (confirmation) {
      if (submission.kind === 'rhythm') return context.body(null, 204);
      return sightSingingPublicationResponse(context, submission, questionId,
        confirmation as SightSingingVerification, results[0].results[0] as StandingRow);
    }
    if (!await hasResultEdition(db, member.id, edition)) return context.json({ error: 'question_version_not_found' }, 404);
    return context.json({ error: 'result_conflict' }, 409);
  };
}
