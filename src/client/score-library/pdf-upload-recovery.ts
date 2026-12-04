import { z } from "zod";
import { PDF_UPLOAD_RECOVERY_MS, pdfUploadIdSchema } from "../../shared/pdf-uploads";
import { diagnosticReadText } from "../diagnostics/diagnostics";

const keyPrefix = "same-page:pdf-upload:";
const recordSchema = z.object({
  id: pdfUploadIdSchema,
  name: z.string(),
  size: z.number(),
  sentAt: z.number(),
  revision: z.number().optional(),
  keepGeneratedXml: z.boolean().optional(),
});
export type PdfUploadRecord = z.infer<typeof recordSchema>;

const ownerPrefix = (userId: string) => keyPrefix + JSON.stringify([userId]).slice(0, -1);

export function pdfUploadJournal(userId: string, path: string) {
  const prefix = keyPrefix + JSON.stringify([userId, path]).slice(0, -1) + ",";
  const key = (id: string) => prefix + JSON.stringify(id) + "]";
  return {
    save(record: PdfUploadRecord) {
      try { localStorage.setItem(key(record.id), JSON.stringify(record)); } catch { /* The active dialog can still recover. */ }
    },
    remove(id: string) {
      try { localStorage.removeItem(key(id)); } catch { /* Storage may be unavailable. */ }
    },
    pending(): PdfUploadRecord[] {
      try {
        return Object.keys(localStorage).filter(key => key.startsWith(prefix)).flatMap(key => {
          const parsed = recordSchema.safeParse(JSON.parse(localStorage.getItem(key) ?? "null"));
          if (!parsed.success || Date.now() >= parsed.data.sentAt + PDF_UPLOAD_RECOVERY_MS) {
            localStorage.removeItem(key);
            return [];
          }
          return [parsed.data];
        }).sort((a, b) => a.sentAt - b.sentAt);
      } catch { return []; }
    },
  };
}

export function clearPdfUploadJournal(userId: string) {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(ownerPrefix(userId) + ",")) localStorage.removeItem(key);
    }
  } catch { /* Storage may be unavailable. */ }
}

export async function readPdfUpload(path: string, id: string, signal: AbortSignal) {
  const { response, body: text } = await diagnosticReadText(`${path}/uploads/${id}`, { signal, cache: "no-store" });
  let body: unknown;
  try { body = text === undefined ? await response.json() : JSON.parse(text); }
  catch { body = null; }
  if (body && typeof body === "object" && "error" in body) {
    if (response.status === 404 && body.error === "pdf_upload_not_found") return { status: "missing" } as const;
    if (response.status === 410 && body.error === "pdf_upload_expired") return { status: "expired" } as const;
    if (response.status === 409 && body.error === "version_conflict") return { status: "conflict" } as const;
    if (response.status === 202 && body.error === "pdf_upload_pending") return { status: "pending" } as const;
  }
  if (!response.ok || response.status !== 200) throw new Error("pdf_upload_unconfirmed");
  return { status: "saved", body } as const;
}
