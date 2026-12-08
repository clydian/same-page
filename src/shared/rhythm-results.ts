import { z } from 'zod';
import { sightSingingScoreSchema, sightSingingSpeedSchema, sightSingingVoiceNameSchema } from './sight-singing-results';

export const rhythmLatencyLimit = 300;
export const rhythmVoiceIdSchema = z.string().max(64).regex(/^\d+:\d+:\d+$/);
const rhythmBadgeSchema = z.enum(['near', 'all', 'perfect']);
export type RhythmBadge = z.infer<typeof rhythmBadgeSchema>;
const rhythmResultFields = z.object({
  id: z.uuid(), version: z.number().int().positive(), score: sightSingingScoreSchema,
  voiceId: rhythmVoiceIdSchema, voiceName: sightSingingVoiceNameSchema,
  speed: sightSingingSpeedSchema, rhythmBadge: rhythmBadgeSchema.optional(),
}).strict();
export const rhythmResultSubmissionSchema = rhythmResultFields.extend({
  delay: z.number().int().min(-rhythmLatencyLimit).max(rhythmLatencyLimit),
  metronome: z.boolean(), backing: z.boolean(),
}).refine(({ score, rhythmBadge }) => score > 0 && (rhythmBadge !== 'perfect' || score === 100));
export type RhythmResultSubmission = z.infer<typeof rhythmResultSubmissionSchema>;

const rhythmRankSchema = rhythmResultFields.extend({
  questionId: z.uuid(), displayName: z.string(),
});
const publishedRhythmResultSchema = rhythmRankSchema.extend({ own: z.boolean() });
export type PublishedRhythmResult = z.infer<typeof publishedRhythmResultSchema>;
export const rhythmResultsResponseSchema = z.object({
  results: z.array(publishedRhythmResultSchema),
  voices: z.array(sightSingingVoiceNameSchema),
  speed: z.union([sightSingingSpeedSchema, z.literal('all')]).optional(),
});
export const rhythmLeaderboardSchema = z.object({
  boards: z.array(z.object({
    questionId: z.uuid(), version: z.number().int().positive(),
    voiceId: rhythmVoiceIdSchema, voiceName: sightSingingVoiceNameSchema, count: z.number().int().positive(),
    results: z.array(rhythmRankSchema),
  })),
});
export type RhythmLeaderboard = z.infer<typeof rhythmLeaderboardSchema>;
