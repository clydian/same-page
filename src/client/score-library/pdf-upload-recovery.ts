import { z } from "zod";
import { PDF_UPLOAD_RECOVERY_MS, pdfUploadIdSchema } from "../../shared/pdf-uploads";
import { diagnosticFetch } from "../diagnostics/diagnostics";
import { uploadBody, UPLOAD_TIMEOUT_MS, type UploadProgress } from "./upload-transport";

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

export async function sendPdfUpload(
  path: string, file: File, uploadId: string, controller: AbortController,
  onProgress: (progress: UploadProgress) => void, expectedRevision?: number,
) {
  const form = new FormData();
  form.set("file", file);
  if (expectedRevision !== undefined) form.set("expectedRevision", String(expectedRevision));
  form.set("uploadId", uploadId);
  const { signal } = controller;
  const timer = window.setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const response = await uploadBody(path, form, signal, onProgress);
    const payload: unknown = await response.json().catch(() => null);
    signal.throwIfAborted();
    return { response, payload };
  } finally {
    window.clearTimeout(timer);
  }
}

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
  const response = await diagnosticFetch(`${path}/uploads/${id}`, { signal, cache: "no-store" });
  const body: unknown = await response.json().catch(() => null);
  if (body && typeof body === "object" && "error" in body) {
    if (response.status === 404 && body.error === "pdf_upload_not_found") return { status: "missing" } as const;
    if (response.status === 410 && body.error === "pdf_upload_expired") return { status: "expired" } as const;
    if (response.status === 409 && body.error === "version_conflict") return { status: "conflict" } as const;
    if (response.status === 202 && body.error === "pdf_upload_pending") return { status: "pending" } as const;
  }
  if (!response.ok || response.status !== 200) throw new Error("pdf_upload_unconfirmed");
  return { status: "saved", body } as const;
}
