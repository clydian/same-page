import { diagnosticReportMaxBytes } from "../src/shared/diagnostic-report";

type DiagnosticBody = { error: 400 | 413 } | { value: unknown };

export async function readDiagnosticBody(request: Request, kind: "report" | "status" | "quality"): Promise<DiagnosticBody> {
  const reader = request.body?.getReader();
  if (!reader) return { error: 400 };
  // Count actual bytes before decoding, even without a reliable Content-Length.
  const bytes = new Uint8Array(kind === "report" ? diagnosticReportMaxBytes : kind === "quality" ? 2048 : 128);
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (length + chunk.value.byteLength > bytes.length) {
        await reader.cancel();
        return { error: 413 };
      }
      bytes.set(chunk.value, length);
      length += chunk.value.byteLength;
    }
  } catch (error) {
    // Only anonymous submissions map interrupted uploads to invalid_report.
    if (kind === "status") throw error;
    return { error: 400 };
  } finally {
    reader.releaseLock();
  }
  try {
    const decoder = new TextDecoder("utf-8", { fatal: kind !== "status", ignoreBOM: false });
    return { value: JSON.parse(decoder.decode(bytes.subarray(0, length))) };
  } catch {
    return { error: 400 };
  }
}
