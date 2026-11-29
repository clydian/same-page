import { z } from "zod";
import { versionPublicationRequestSchema } from "./scores";

export const PDF_UPLOAD_RECOVERY_MS = 24 * 60 * 60_000;
export const pdfUploadIdSchema = z.uuid();
export const pdfPublicationRequestSchema = versionPublicationRequestSchema.extend({
  uploadId: pdfUploadIdSchema.optional(),
});
