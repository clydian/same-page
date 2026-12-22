import type { Context } from 'hono';
import type { PracticeLeaderboard, SightSingingExtraBadge } from '../../src/shared/sight-singing-results';
import type { AppEnvironment } from '../env';
import { activeResultActor, assertPracticeUser, readOrdinaryPracticeMember, resultBadges } from './practice-result-storage';

import type { RhythmBadge } from '../../src/shared/rhythm-results';
import type { PracticeQuestionType } from '../../src/shared/sight-singing';

type BadgeFields = { perfect: number; writtenOctave: number; badge: SightSingingExtraBadge | null };
type LeaderboardRow = Omit<PracticeLeaderboard['results'][number], 'perfect' | 'writtenOctave' | 'badge' | 'own' | 'rhythmBadge'> & BadgeFields & { rhythmBadge: RhythmBadge | null; participantCount: number; own: number; place: number; tied: number };

export async function practiceLeaderboard(context: Context<AppEnvironment>, kind: PracticeQuestionType) {
  const rhythm = kind === 'rhythm';
  const table = rhythm ? 'rhythm_rankable_results' : 'sight_singing_best_results';
  const fields = rhythm ? '0 AS perfect, 0 AS writtenOctave, NULL AS badge, result.rhythm_badge AS rhythmBadge'
    : 'result.perfect, result.written_octave AS writtenOctave, result.badge, NULL AS rhythmBadge';
  const { choirId } = context.req.param();
  const db = context.env.DB;
  const member = await readOrdinaryPracticeMember(context, choirId);
  assertPracticeUser(context, member.userId, 'optional');
  const personalized = Boolean(context.req.header('x-same-page-owner-user-id'));
  context.header('Cache-Control', 'no-store');
  // Rank each singer's best across editions before filtering to the podium and the viewer.
  const listing = await db.prepare(`WITH per_singer AS (
      SELECT result.id, result.question_id AS questionId, result.version, result.score_hundredths, result.voice_name AS voiceName,
        result.speed, ${fields}, singer.display_name AS displayName, result.achieved_order,
        result.membership_id = ? AS own,
        ROW_NUMBER() OVER (PARTITION BY result.question_id, result.membership_id ORDER BY result.score_hundredths DESC, result.achieved_order) AS best
      FROM ${table} result
      JOIN membership_capabilities singer ON singer.choir_id = result.choir_id AND singer.id = result.membership_id
      JOIN sight_singing_questions question ON question.choir_id = result.choir_id AND question.id = result.question_id
      WHERE result.choir_id = ? AND question.exercise_type = ? AND ${activeResultActor}
    ), ranked AS (
      SELECT *, RANK() OVER podium AS place,
        COUNT(*) OVER (podium RANGE BETWEEN CURRENT ROW AND CURRENT ROW) > 1 AS tied,
        COUNT(*) OVER (podium ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS participantCount
      FROM per_singer WHERE best = 1
      WINDOW podium AS (PARTITION BY questionId ORDER BY score_hundredths DESC)
    )
    SELECT id, questionId, version, score_hundredths / 100.0 AS score, voiceName, displayName, speed, perfect, writtenOctave, badge, rhythmBadge, participantCount, own, place, tied
    FROM ranked WHERE place <= 3 OR own ORDER BY questionId, place, achieved_order`)
    .bind(personalized ? member.id : null, choirId, kind, member.id).all<LeaderboardRow>();
  const counts = new Map<string, PracticeLeaderboard['participants'][number]>();
  const results: PracticeLeaderboard['results'] = [];
  const includeBadges = context.req.query('badges') === '1';
  for (const { perfect, writtenOctave, badge, rhythmBadge, participantCount, own, place, tied, ...row } of listing.results) {
    const { questionId, id, score } = row;
    const summary = counts.get(questionId) ?? { questionId, count: participantCount };
    const badges = rhythm ? (includeBadges && rhythmBadge ? { rhythmBadge } : {})
      : resultBadges(perfect, writtenOctave, includeBadges ? badge : undefined);
    if (own) summary.personal = { id, score, place, tied: Boolean(tied), ...badges };
    counts.set(questionId, summary);
    if (place <= 3) results.push({ ...row, ...badges, ...(own ? { own: true } : {}) });
  }
  return context.json({ results, participants: Array.from(counts.values()) });
}
