import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { rhythmResultSubmissionSchema, rhythmVoiceIdSchema, type PublishedRhythmResult, type RhythmBadge, type RhythmLeaderboard } from '../../src/shared/rhythm-results';
import type { AppEnvironment } from '../env';
import { limitDriveMutation } from '../security/drive-rate-limit';
import {
  activeResultActor, hasResultEdition, prepareResultReceipt, readOrdinaryPracticeMember, readResultMember, readResultReceipt,
  readResultWriter, resultEdition, resultUuid, resultVersion, withdrawPracticeResult,
} from './practice-result-storage';

const path = '/choirs/:choirId/rhythm/questions/:questionId/results';
const leaderboardPath = '/choirs/:choirId/rhythm/leaderboard';
type RankRow = Omit<PublishedRhythmResult, 'own' | 'rhythmBadge'> & { rhythmBadge: RhythmBadge | null };
type ResultRow = RankRow & { own: number };
type LeaderboardRow = RankRow & { participantCount: number };

export const rhythmResultRoutes = new Hono<AppEnvironment>();
rhythmResultRoutes.use(path, async (context, next) => { context.header('Cache-Control', 'no-store'); await next(); });

rhythmResultRoutes.get(leaderboardPath, async context => {
  context.header('Cache-Control', 'no-store');
  const { choirId } = context.req.param(), db = context.env.DB;
  const member = await readOrdinaryPracticeMember(context, choirId);
  // Each current edition and voice has its own bests and participant count.
  const listing = await db.prepare(`WITH ranked AS (
    SELECT result.id, result.question_id AS questionId, result.version, result.voice_id AS voiceId, result.voice_name AS voiceName,
      result.score_hundredths, result.rhythm_badge AS rhythmBadge, result.achieved_order, singer.display_name AS displayName,
      RANK() OVER podium AS place,
      COUNT(*) OVER (podium ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS participantCount
    FROM rhythm_best_results result
    JOIN sight_singing_questions question ON question.choir_id = result.choir_id AND question.id = result.question_id
      AND question.version = result.version AND question.exercise_type = 'rhythm'
    JOIN membership_capabilities singer ON singer.choir_id = result.choir_id AND singer.id = result.membership_id
    WHERE result.choir_id = ? AND ${activeResultActor}
    WINDOW podium AS (PARTITION BY result.question_id, result.version, result.voice_id ORDER BY result.score_hundredths DESC)
  )
  SELECT id, questionId, version, voiceId, voiceName, score_hundredths / 100.0 AS score,
    1 AS speed, rhythmBadge, displayName, participantCount
  FROM ranked WHERE place <= 3 ORDER BY questionId, voiceId, place, achieved_order`)
    .bind(choirId, member.id).all<LeaderboardRow>();
  const boards = new Map<string, RhythmLeaderboard['boards'][number]>();
  for (const { participantCount, rhythmBadge, ...row } of listing.results) {
    const { questionId, version, voiceId, voiceName } = row;
    const key = `${questionId}:${version}:${voiceId}`;
    const board = boards.get(key) ?? { questionId, version, voiceId, voiceName, count: participantCount, results: [] };
    board.results.push({ ...row, ...(rhythmBadge && { rhythmBadge }) });
    boards.set(key, board);
  }
  return context.json({ boards: Array.from(boards.values()) });
});

rhythmResultRoutes.get(path, async context => {
  const { choirId, questionId } = context.req.param(), db = context.env.DB;
  const member = await readResultMember(context, choirId);
  const version = resultVersion.safeParse(context.req.query('version'));
  const voice = rhythmVoiceIdSchema.safeParse(context.req.query('voiceId'));
  if (!resultUuid.safeParse(questionId).success || !version.success || !voice.success) return context.json({ error: 'invalid_question_version' }, 400);
  if (!await hasResultEdition(db, member.id, resultEdition('rhythm', choirId, questionId, version.data))) return context.json({ error: 'question_version_not_found' }, 404);
  const listing = await db.prepare(`SELECT result.id, result.question_id AS questionId, result.version,
    result.score_hundredths / 100.0 AS score, 1 AS speed, result.voice_id AS voiceId, result.voice_name AS voiceName,
    result.rhythm_badge AS rhythmBadge, singer.display_name AS displayName, result.membership_id = ? AS own
    FROM rhythm_best_results result JOIN membership_capabilities singer ON singer.choir_id = result.choir_id AND singer.id = result.membership_id
    WHERE result.choir_id = ? AND result.question_id = ? AND result.version = ? AND result.voice_id = ?
      AND ${activeResultActor}
    ORDER BY result.score_hundredths DESC, result.achieved_order`)
    .bind(member.id, choirId, questionId, version.data, voice.data, member.id).all<ResultRow>();
  const includeBadges = context.req.query('badges') === '1';
  return context.json({ results: listing.results.map(({ own, rhythmBadge, ...row }) =>
    ({ ...row, own: own === 1, ...(includeBadges && rhythmBadge && { rhythmBadge }) })), voices: [] });
});

rhythmResultRoutes.post(path, bodyLimit({ maxSize: 4096 }), async context => {
  const { choirId, questionId } = context.req.param(), db = context.env.DB;
  const member = await readResultWriter(context, choirId);
  const input = rhythmResultSubmissionSchema.safeParse(await context.req.json().catch(() => null));
  if (!resultUuid.safeParse(questionId).success || !input.success) return context.json({ error: 'invalid_result' }, 400);
  const { id, version, score, voiceId, voiceName, delay, rhythmBadge } = input.data;
  const edition = resultEdition('rhythm', choirId, questionId, version);
  if (!await hasResultEdition(db, member.id, edition)) return context.json({ error: 'question_version_not_found' }, 404);
  const limited = await limitDriveMutation(context, member.userId, 'publish-rhythm-result', 30);
  if (limited) return limited;

  const { insert, promotion, verified } = await prepareResultReceipt(db, 'rhythm', {
    choirId, questionId, version, membershipId: member.id, resultId: id,
  }, [score, voiceId, voiceName, delay, ...(rhythmBadge ? [rhythmBadge] : [])], edition);
  const promote = db.prepare(`INSERT INTO rhythm_best_results(choir_id, question_id, version, membership_id, id, voice_id, voice_name, score_hundredths, rhythm_badge, achieved_order)
    SELECT choir_id, question_id, version, membership_id, id, ?, ?, ?, ?, sequence
    ${promotion.sql}
    ON CONFLICT(choir_id, question_id, version, voice_id, membership_id) DO UPDATE SET
      id = excluded.id, voice_name = excluded.voice_name, score_hundredths = excluded.score_hundredths,
      rhythm_badge = excluded.rhythm_badge, achieved_order = excluded.achieved_order
    WHERE excluded.score_hundredths > rhythm_best_results.score_hundredths`)
    .bind(voiceId, voiceName, Math.round(score * 100), rhythmBadge ?? null, ...promotion.bindings);
  const verify = db.prepare(`SELECT 1 WHERE ${verified.sql}`).bind(...verified.bindings);
  const [, , status] = await db.batch([insert, promote, verify]);
  if (status.results.length) return context.body(null, 204);
  if (!await hasResultEdition(db, member.id, edition)) return context.json({ error: 'question_version_not_found' }, 404);
  return context.json({ error: 'result_conflict' }, 409);
});

rhythmResultRoutes.get(`${path}/:resultId`, readResultReceipt('rhythm'));

rhythmResultRoutes.delete(`${path}/:resultId`, withdrawPracticeResult('rhythm'));
