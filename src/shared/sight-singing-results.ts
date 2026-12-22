import { z } from 'zod';

export const sightSingingSpeeds = [.5, .75, 1, 1.25, 1.5] as const;
export const sightSingingSpeedSchema = z.literal(sightSingingSpeeds);

export const sightSingingScoreSchema = z.number().min(0).max(100)
  .refine(score => Math.round(score * 100) / 100 === score, { message: 'Use at most two decimal places' });
export const sightSingingVoiceNameSchema = z.string().trim().min(1).max(240);

// Strip only the numbered suffixes produced by previous singing clients.
const lineSuffix = / · (?:第 \d+ 行谱 · 声部|第 \d+ 行譜 · 聲部|Staff \d+ · Voice|System \d+ · Stimme|Portée \d+ · Voix|(?:Pentagrama|Pauta) \d+ · Voz|Rigo \d+ · Voce|譜表 \d+ · 声部|보표 \d+ · 성부) \d+$/u;
export function singingPartName(name: string) {
  return name.replace(lineSuffix, '') || name;
}

export const sightSingingPartIdSchema = z.string().max(64).regex(/^\d+$/);
export const sightSingingVoiceIdSchema = z.string().max(64).regex(/^\d+:\d+:\d+$/);
const sightSingingResultFields = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  score: sightSingingScoreSchema,
  voiceId: sightSingingVoiceIdSchema,
  voiceName: sightSingingVoiceNameSchema,
  speed: sightSingingSpeedSchema,
}).strict();
// Levels 2 and 3 are already represented by the original perfect/register flags.
const extraBadgeSchema = z.literal([1, 4, 5]);
export type SightSingingExtraBadge = z.infer<typeof extraBadgeSchema>;
export const sightSingingResultSubmissionSchema = sightSingingResultFields.extend({ perfect: z.boolean(), writtenOctave: z.boolean(), badge: extraBadgeSchema.optional() })
  .refine(({ score, perfect, writtenOctave, badge }) => (!perfect || score > 0) && (!writtenOctave || perfect) &&
    (badge === undefined || (badge === 1 ? !perfect && score >= 47.5 : perfect && score === 100 && (badge === 5) === writtenOctave)));

const publishedSightSingingResultSchema = sightSingingResultFields.extend({
  questionId: z.uuid(),
  displayName: z.string(),
  own: z.boolean(),
  perfect: z.literal(true).optional(),
  writtenOctave: z.literal(true).optional(),
  badge: extraBadgeSchema.optional(),
});

const standingPlace = z.number().int().positive();
const standingNeighbor = z.object({
  id: z.uuid(), displayName: z.string(), score: sightSingingScoreSchema,
  position: standingPlace, place: standingPlace, tied: z.boolean(),
});
export type SightSingingStandingNeighbor = z.infer<typeof standingNeighbor>;
const sightSingingStandingSchema = z.object({
  place: standingPlace, tied: z.boolean(), participants: standingPlace,
  previous: z.object({ place: standingPlace, score: sightSingingScoreSchema }).optional(),
  nearby: z.array(standingNeighbor).max(8),
});
export type SightSingingStanding = z.infer<typeof sightSingingStandingSchema>;

export const sightSingingResultResponseSchema = z.object({
  result: publishedSightSingingResultSchema, published: z.boolean(), standing: sightSingingStandingSchema,
});
export const sightSingingResultsResponseSchema = z.object({
  results: z.array(publishedSightSingingResultSchema),
  voices: z.array(sightSingingVoiceNameSchema),
  voiceId: sightSingingVoiceIdSchema.optional(),
  partId: sightSingingPartIdSchema.optional(),
  partName: sightSingingVoiceNameSchema.optional(),
});
export const rhythmBadgeSchema = z.enum(['near', 'all', 'perfect']);
const leaderboardEntry = publishedSightSingingResultSchema.pick({
  id: true, questionId: true, version: true, score: true, voiceName: true, displayName: true, speed: true, perfect: true, writtenOctave: true, badge: true,
}).extend({ own: z.boolean().optional(), rhythmBadge: rhythmBadgeSchema.optional() });
export const practiceLeaderboardSchema = z.object({
  results: z.array(leaderboardEntry),
  participants: z.array(z.object({
    questionId: z.uuid(), count: z.number().int().nonnegative(),
    personal: leaderboardEntry.pick({ id: true, score: true, rhythmBadge: true, perfect: true, writtenOctave: true, badge: true })
      .extend({ place: standingPlace, tied: z.boolean() }).optional(),
  })),
});
export type PracticeLeaderboard = z.infer<typeof practiceLeaderboardSchema>;
export type SightSingingResultSubmission = z.infer<typeof sightSingingResultSubmissionSchema>;
export type PublishedSightSingingResult = z.infer<typeof publishedSightSingingResultSchema>;
