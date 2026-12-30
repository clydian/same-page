import { z } from "zod";

export const attachmentSchema = z.object({
  id: z.string(), scoreId: z.string(), name: z.string(), kind: z.enum(["link", "audio", "pdf", "markdown", "musicxml"]),
  sourcePdfVersionId: z.string().nullish(),
  source: z.enum(["user", "generated"]).optional(),
  url: z.string().nullable(), sizeBytes: z.number().int().nonnegative(), revision: z.number().int().positive(),
  updatedAt: z.number(), trashExpiresAt: z.number().nullable(), scoreName: z.string().optional(),
});
export type ScoreAttachment = z.infer<typeof attachmentSchema>;
export const attachmentListSchema = z.object({ attachments: z.array(attachmentSchema) });
