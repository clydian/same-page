import type { Context } from 'hono';
import type { SightSingingLeaderboard, SightSingingExtraBadge } from '../../src/shared/sight-singing-results';
import type { AppEnvironment } from '../env';
import { activeResultActor, practiceResultRoutes, readOrdinaryPracticeMember, resultBadges } from './practice-result-storage';

type BadgeFields = { perfect: number; writtenOctave: number; badge: SightSingingExtraBadge | null };
type LeaderboardRow = Omit<SightSingingLeaderboard['results'][number], 'perfect' | 'writtenOctave' | 'badge'> & BadgeFields & { participantCount: number };

export const sightSingingResultRoutes = practiceResultRoutes('sight-singing', leaderboard);

async function leaderboard(context: Context<AppEnvironment>) {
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
}
