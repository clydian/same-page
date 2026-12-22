import type { Context } from 'hono';
import type { PublishedRhythmResult, RhythmBadge, RhythmLeaderboard } from '../../src/shared/rhythm-results';
import type { AppEnvironment } from '../env';
import { readPracticeMember } from './practice-member';
import { activeResultActor, practiceResultRoutes } from './practice-result-storage';

import { practiceLeaderboard } from './practice-leaderboard';

type RankRow = Omit<PublishedRhythmResult, 'own' | 'rhythmBadge'> & { rhythmBadge: RhythmBadge | null };
type LeaderboardRow = RankRow & { participantCount: number };

export const rhythmResultRoutes = practiceResultRoutes('rhythm', leaderboard);

async function leaderboard(context: Context<AppEnvironment>) {
  if (context.req.query('scope') === 'overall') return practiceLeaderboard(context, 'rhythm');
  context.header('Cache-Control', 'no-store');
  const { choirId } = context.req.param(), db = context.env.DB;
  const member = await readPracticeMember(context, choirId, 'optional');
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
}
