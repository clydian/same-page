import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import {
  sightSingingSpeedSchema, sightSingingVoiceIdSchema, sightSingingVoiceNameSchema, type PublishedSightSingingResult, type SightSingingLeaderboard,
  type SightSingingExtraBadge,
} from '../../src/shared/sight-singing-results';
import type { AppEnvironment } from '../env';
import {
  activeResultActor, publishPracticeResult, readOrdinaryPracticeMember, readResultListing, readResultMember, readResultReceipt,
  resultBadges, resultEdition, resultUuid, resultVersion, withdrawPracticeResult,
} from './practice-result-storage';

const path = '/choirs/:choirId/sight-singing/questions/:questionId/results';
const leaderboardPath = '/choirs/:choirId/sight-singing/leaderboard';

type BadgeFields = { perfect: number; writtenOctave: number; badge: SightSingingExtraBadge | null };
type ResultRow = Omit<PublishedSightSingingResult, 'own' | 'perfect' | 'writtenOctave' | 'badge'> & BadgeFields & { own: number };
type LeaderboardRow = Omit<SightSingingLeaderboard['results'][number], 'perfect' | 'writtenOctave' | 'badge'> & BadgeFields & { participantCount: number };

export const sightSingingResultRoutes = new Hono<AppEnvironment>();
sightSingingResultRoutes.use(path, async (context, next) => { context.header('Cache-Control', 'no-store'); await next(); });

sightSingingResultRoutes.get(leaderboardPath, async context => {
  const { choirId } = context.req.param();
  const db = context.env.DB;
  const member = await readOrdinaryPracticeMember(context, choirId);
  context.header('Cache-Control', 'no-store');
  // Count every singer's best result before filtering to the podium.
  const listing = await db.prepare(`WITH per_singer AS (
      SELECT result.id, result.question_id AS questionId, result.version, result.score_hundredths, result.voice_name AS voiceName,
        result.speed, result.perfect, result.written_octave AS writtenOctave, result.badge, singer.display_name AS displayName, result.achieved_order,
        ROW_NUMBER() OVER (PARTITION BY result.question_id, result.membership_id ORDER BY result.score_hundredths DESC, result.achieved_order) AS best
      FROM sight_singing_best_results result
      JOIN membership_capabilities singer ON singer.choir_id = result.choir_id AND singer.id = result.membership_id
      JOIN sight_singing_questions question ON question.choir_id = result.choir_id AND question.id = result.question_id
      WHERE result.choir_id = ? AND question.exercise_type = 'sight-singing' AND ${activeResultActor}
    ), ranked AS (
      SELECT *, RANK() OVER podium AS place,
        COUNT(*) OVER (podium ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS participantCount
      FROM per_singer WHERE best = 1
      WINDOW podium AS (PARTITION BY questionId ORDER BY score_hundredths DESC)
    )
    SELECT id, questionId, version, score_hundredths / 100.0 AS score, voiceName, displayName, speed, perfect, writtenOctave, badge, participantCount
    FROM ranked WHERE place <= 3 ORDER BY questionId, place, achieved_order`).bind(choirId, member.id).all<LeaderboardRow>();
  const counts = new Map<string, number>();
  const includeBadges = context.req.query('badges') === '1';
  const results = listing.results.map(({ perfect, writtenOctave, badge, participantCount, ...row }) => {
    counts.set(row.questionId, participantCount);
    return { ...row, ...resultBadges(perfect, writtenOctave, includeBadges ? badge : undefined) };
  });
  const participants = Array.from(counts, ([questionId, count]) => ({ questionId, count }));
  return context.json({ results, participants });
});

sightSingingResultRoutes.get(path, async context => {
  const { choirId, questionId } = context.req.param();
  const db = context.env.DB;
  const member = await readResultMember(context, choirId);
  const id = resultUuid.safeParse(questionId);
  const version = resultVersion.optional().safeParse(context.req.query('version'));
  const voice = sightSingingVoiceNameSchema.optional().safeParse(context.req.query('voice'));
  const voiceId = sightSingingVoiceIdSchema.optional().safeParse(context.req.query('voiceId'));
  if (!id.success || !version.success || !voice.success || !voiceId.success) return context.json({ error: 'invalid_question_version' }, 400);
  const speed = z.coerce.number().pipe(sightSingingSpeedSchema).optional().safeParse(context.req.query('speed'));
  if (!speed.success) return context.json({ error: 'invalid_speed' }, 400);
  const requested = version.data ?? null;
  const scores = db.prepare(`WITH ranked AS (
    SELECT result.*,
      ROW_NUMBER() OVER (PARTITION BY membership_id ORDER BY result.score_hundredths DESC, achieved_order) AS position
    FROM sight_singing_best_results result
    WHERE choir_id = ? AND question_id = ? AND (? IS NULL OR version = ?)
      AND (? IS NULL OR voice_name = ?) AND (? IS NULL OR voice_id = ?) AND (? IS NULL OR speed = ?)
  )
  SELECT result.id, result.question_id AS questionId, result.version, result.score_hundredths / 100.0 AS score, result.speed,
    result.perfect, result.written_octave AS writtenOctave, result.badge,
    result.voice_id AS voiceId, result.voice_name AS voiceName, singer.display_name AS displayName,
    result.membership_id = ? AS own
  FROM ranked result JOIN membership_capabilities singer
    ON singer.id = result.membership_id AND singer.choir_id = result.choir_id
  WHERE result.position = 1 AND ${activeResultActor}
  ORDER BY result.score_hundredths DESC, result.achieved_order`)
    .bind(choirId, id.data, requested, requested, voice.data ?? null, voice.data ?? null, voiceId.data ?? null, voiceId.data ?? null,
      speed.data ?? null, speed.data ?? null, member.id, member.id);
  const facets = db.prepare(`SELECT DISTINCT result.voice_name AS voice
    FROM sight_singing_best_results result JOIN membership_capabilities singer
    ON singer.id = result.membership_id AND singer.choir_id = result.choir_id
    WHERE result.choir_id = ? AND result.question_id = ? AND ${activeResultActor} ORDER BY voice`)
    .bind(choirId, id.data, member.id);
  const snapshot = await readResultListing(db, member.id, resultEdition('sight-singing', choirId, id.data, requested), scores, facets);
  if (!snapshot) return context.json({ error: 'question_version_not_found' }, 404);
  const [listing, metadata] = snapshot;
  const results = (listing.results as ResultRow[]).map(({ own, perfect, writtenOctave, badge, ...row }) =>
    ({ ...row, own: own === 1, ...resultBadges(perfect, writtenOctave, context.req.query('badges') === '1' ? badge : undefined) }));
  return context.json({ results, voices: (metadata.results as { voice: string }[]).map(row => row.voice),
    ...(voiceId.data && { voiceId: voiceId.data }) });
});

sightSingingResultRoutes.post(path, bodyLimit({ maxSize: 4096 }), publishPracticeResult('sight-singing'));

sightSingingResultRoutes.get(`${path}/:resultId`, readResultReceipt('sight-singing'));

sightSingingResultRoutes.delete(`${path}/:resultId`, withdrawPracticeResult('sight-singing'));
