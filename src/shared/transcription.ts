import { z } from "zod";

export const transcriptionPdfLimit = 4 * 1024 * 1024;
export const transcriptionPageLimit = 12;
export const transcriptionSourceSchema = z.object({ scoreId: z.string().min(1), versionId: z.string().min(1) });
export const transcriptionJobSchema = z.object({
  id: z.uuid(),
  state: z.enum(["running", "ready", "failed", "cancelled", "expired", "revoked"]),
});
export type TranscriptionJob = z.infer<typeof transcriptionJobSchema>;
