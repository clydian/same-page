import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { rhythmVoiceIdSchema, type PublishedRhythmResult, type RhythmBadge, type RhythmLeaderboard } from '../../src/shared/rhythm-results';
import { sightSingingSpeedSchema } from '../../src/shared/sight-singing-results';
import type { AppEnvironment } from '../env';
import {
  activeResultActor, publishPracticeResult, readOrdinaryPracticeMember, readResultListing, readResultMember, readResultReceipt,
  resultEdition, resultUuid, resultVersion, withdrawPracticeResult,
} from './practice-result-storage';

const path = '/choirs/:choirId/rhythm/questions/:questionId/results';
const leaderboardPath = '/choirs/:choirId/rhythm/leaderboard';
type RankRow = Omit<PublishedRhythmResult, 'own' | 'rhythmBadge'> & { rhythmBadge: RhythmBadge | null };
type ResultRow = RankRow & { own: number };
type LeaderboardRow = RankRow & { participantCount: number };

export const rhythmResultRoutes = new Hono<AppEnvironment>();
const requestedSpeed = z.union([z.literal('all'), z.coerce.number().pipe(sightSingingSpeedSchema)]).optional();
rhythmResultRoutes.use(path, async (context, next) => { context.header('Cache-Control', 'no-store'); await next(); });

rhythmResultRoutes.get(leaderboardPath, async context => {
  context.header('Cache-Control', 'no-store');
  const { choirId } = context.req.param(), db = context.env.DB;
  const member = await readOrdinaryPracticeMember(context, choirId);
  const allSpeeds = context.req.query('speed') === 'all';
  // Each current edition and voice has its own bests and participant count.
  const listing = await db.prepare(`WITH bests AS (
    SELECT result.*, ROW_NUMBER() OVER (
      PARTITION BY result.question_id, result.version, result.voice_id, result.membership_id
      ORDER BY result.score_hundredths DESC, result.achieved_order
    ) AS best
    FROM rhythm_rankable_results result
    JOIN sight_singing_questions question ON question.choir_id = result.choir_id AND question.id = result.question_id
      AND question.version = result.version AND question.exercise_type = 'rhythm'
    WHERE result.choir_id = ? AND (? OR result.speed = 1)
  ), ranked AS (
    SELECT result.id, result.question_id AS questionId, result.version, result.voice_id AS voiceId, result.voice_name AS voiceName, result.speed,
      result.score_hundredths, result.rhythm_badge AS rhythmBadge, result.achieved_order, singer.display_name AS displayName,
      RANK() OVER podium AS place,
      COUNT(*) OVER (podium ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS participantCount
    FROM bests result
    JOIN membership_capabilities singer ON singer.choir_id = result.choir_id AND singer.id = result.membership_id
    WHERE result.best = 1 AND ${activeResultActor}
    WINDOW podium AS (PARTITION BY result.question_id, result.version, result.voice_id ORDER BY result.score_hundredths DESC)
  )
  SELECT id, questionId, version, voiceId, voiceName, score_hundredths / 100.0 AS score,
    speed, rhythmBadge, displayName, participantCount
  FROM ranked WHERE place <= 3 ORDER BY questionId, voiceId, place, achieved_order`)
    .bind(choirId, Number(allSpeeds), member.id).all<LeaderboardRow>();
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
  const speed = requestedSpeed.safeParse(context.req.query('speed'));
  if (!speed.success) return context.json({ error: 'invalid_speed' }, 400);
  // Old clients expect exclusively 1× rows when the parameter is absent.
  const rate = speed.data === 'all' ? null : speed.data ?? 1;
  const scores = db.prepare(`WITH bests AS (
    SELECT result.*, ROW_NUMBER() OVER (
      PARTITION BY result.membership_id ORDER BY result.score_hundredths DESC, result.achieved_order
    ) AS best
    FROM rhythm_rankable_results result
    WHERE result.choir_id = ? AND result.question_id = ? AND result.version = ? AND result.voice_id = ?
      AND (? IS NULL OR result.speed = ?)
  )
  SELECT result.id, result.question_id AS questionId, result.version,
    result.score_hundredths / 100.0 AS score, result.speed, result.voice_id AS voiceId, result.voice_name AS voiceName,
    result.rhythm_badge AS rhythmBadge, singer.display_name AS displayName, result.membership_id = ? AS own
    FROM bests result JOIN membership_capabilities singer ON singer.choir_id = result.choir_id AND singer.id = result.membership_id
    WHERE result.best = 1 AND ${activeResultActor}
    ORDER BY result.score_hundredths DESC, result.achieved_order`)
    .bind(choirId, questionId, version.data, voice.data, rate, rate, member.id, member.id);
  const snapshot = await readResultListing(db, member.id, resultEdition('rhythm', choirId, questionId, version.data), scores);
  if (!snapshot) return context.json({ error: 'question_version_not_found' }, 404);
  const [listing] = snapshot;
  const includeBadges = context.req.query('badges') === '1';
  return context.json({ results: (listing.results as ResultRow[]).map(({ own, rhythmBadge, ...row }) =>
    ({ ...row, own: own === 1, ...(includeBadges && rhythmBadge && { rhythmBadge }) })), voices: [], speed: speed.data });
});

rhythmResultRoutes.post(path, bodyLimit({ maxSize: 4096 }), publishPracticeResult('rhythm'));

rhythmResultRoutes.get(`${path}/:resultId`, readResultReceipt('rhythm'));

rhythmResultRoutes.delete(`${path}/:resultId`, withdrawPracticeResult('rhythm'));
