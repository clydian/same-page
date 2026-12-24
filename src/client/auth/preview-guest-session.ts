import { diagnosticFetch } from "../diagnostics/diagnostics";
import { guestSessionResponseSchema, previewChoirResponseSchema, type ChoirSummary } from "../../shared/choirs";

export async function clearGuestSession(signal?: AbortSignal) {
  await diagnosticFetch("/api/guest/session", { method: "DELETE", ...(signal ? { signal } : {}) }).catch(() => null);
}

export async function clearPreviewGuestSession({
  keepForChoirId,
}: {
  keepForChoirId?: string;
} = {}) {
  try {
    const response = await diagnosticFetch("/api/guest/session");
    if (!response.ok) return false;
    const guest = guestSessionResponseSchema.parse(await response.json());
    if (guest.entryKind !== "preview" || guest.choir.id === keepForChoirId) {
      return false;
    }
    await clearGuestSession();
    return true;
  } catch {
    return false;
  }
}

export async function loadPreviewChoir(signal?: AbortSignal): Promise<ChoirSummary | null> {
  try {
    const response = await diagnosticFetch("/api/guest/preview-choir", { signal });
    if (!response.ok) return null;
    return previewChoirResponseSchema.parse(await response.json()).choir;
  } catch {
    return null;
  }
}
