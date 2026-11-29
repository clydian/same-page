import { z } from 'zod';
import { sightSingingScoreSchema, sightSingingVoiceNameSchema } from './sight-singing-results';

export const rhythmVoiceIdSchema = z.string().max(64).regex(/^\d+:\d+:\d+$/);
export const rhythmResultSubmissionSchema = z.object({
  id: z.uuid(), version: z.number().int().positive(), score: sightSingingScoreSchema,
  voiceId: rhythmVoiceIdSchema, voiceName: sightSingingVoiceNameSchema,
  speed: z.literal(1), delay: z.literal(0), metronome: z.literal(true), backing: z.literal(false),
}).strict();
export type RhythmResultSubmission = z.infer<typeof rhythmResultSubmissionSchema>;
