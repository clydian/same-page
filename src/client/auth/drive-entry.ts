import { getCurrentLocale, getMessages } from "../../i18n";
import { guestEntryBudgetMs } from "../connection/guest-admission";
import { untilAborted } from "../platform/abortable";
import { trialMessage } from "../drives/trial-messages";
import { guestJoinStateResponseSchema, guestSessionResponseSchema, type ChoirSummary, type GuestAdmissionRequest, type GuestSessionResponse } from "../../shared/choirs";
import { diagnosticFetch, parseDiagnosticResponse } from "../diagnostics/diagnostics";
import { clearGuestSession } from "./preview-guest-session";

export type DriveEntryResult =
  | { kind: "enter"; choir: ChoirSummary }
  | { kind: "display-name"; choir: ChoirSummary }
  | { kind: "none" }
  | { kind: "failed"; message: string; restart: boolean; guestSessionUnchanged?: true };

async function continueGuest(guest: GuestSessionResponse, authenticated: boolean, signal?: AbortSignal): Promise<DriveEntryResult> {
  const t = getMessages(getCurrentLocale(), "entry");
  if (!authenticated) return { kind: "enter", choir: guest.choir };
  if (guest.entryKind === "preview") {
    await clearGuestSession(signal);
    signal?.throwIfAborted();
    return { kind: "enter", choir: guest.choir };
  }
  const response = await diagnosticFetch("/api/choirs/current-guest/join-state", { signal });
  if (!response.ok) {
    const restart = response.status === 401 || response.status === 403;
    if (restart) await clearGuestSession(signal);
    return { kind: "failed", message: response.status === 403 ? t("admission.removed") : t("admission.unavailable"), restart };
  }
  const state = await parseDiagnosticResponse(response, guestJoinStateResponseSchema);
  signal?.throwIfAborted();
  if (state.status === "joined") {
    await clearGuestSession(signal);
    signal?.throwIfAborted();
    return { kind: "enter", choir: state.choir };
  }
  return { kind: "display-name", choir: state.choir };
}

export async function enterDrive(admission: GuestAdmissionRequest, authenticated: boolean, signal?: AbortSignal): Promise<DriveEntryResult> {
  const t = getMessages(getCurrentLocale(), "entry");
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new DOMException("Guest entry timeout", "TimeoutError")), guestEntryBudgetMs);
  const entrySignal = AbortSignal.any([deadline.signal, ...(signal ? [signal] : [])]);
  try {
    const response = await untilAborted(diagnosticFetch("/api/guest/session", {
      method: "POST", signal: entrySignal, headers: { "content-type": "application/json" }, body: JSON.stringify(admission),
    }), entrySignal);
    if (!response.ok) return { kind: "failed", restart: true, guestSessionUnchanged: true, message: response.status === 429 ? t("admission.rateLimit") : response.status >= 500 ? t("admission.unavailable") : t("admission.invalidCode") };
    const guest = await untilAborted(parseDiagnosticResponse(response, guestSessionResponseSchema), entrySignal);
    entrySignal.throwIfAborted();
    return await untilAborted(continueGuest(guest, authenticated, entrySignal), entrySignal);
  } catch (error) { return { kind: "failed", message: error instanceof DOMException && error.name === "TimeoutError" ? t("admission.timeout") : t("admission.unavailable"), restart: false }; }
  finally { clearTimeout(timer); }
}

export async function resumeDriveEntry(expectedChoirId?: string, signal?: AbortSignal): Promise<DriveEntryResult> {
  const t = getMessages(getCurrentLocale(), "entry");
  try {
    const response = await diagnosticFetch("/api/guest/session", { signal });
    if (response.status === 401 || response.status === 404) return { kind: "none" };
    if (!response.ok) return { kind: "failed", message: t("admission.unavailable"), restart: false };
    const guest = await parseDiagnosticResponse(response, guestSessionResponseSchema);
    signal?.throwIfAborted();
    if (expectedChoirId && guest.choir.id !== expectedChoirId) return { kind: "none" };
    return await continueGuest(guest, true, signal);
  } catch { return { kind: "failed", message: t("admission.unavailable"), restart: false }; }
}

export async function joinDrive(target: { kind: "guest"; choirId: string } | { kind: "open"; choirId: string }, displayName: string, signal?: AbortSignal): Promise<DriveEntryResult> {
  const t = getMessages(getCurrentLocale(), "entry");
  try {
    const response = await diagnosticFetch(target.kind === "guest" ? "/api/choirs/join-current-guest" : "/api/choirs/join", {
      method: "POST", signal, headers: { "content-type": "application/json" },
      body: JSON.stringify(target.kind === "guest" ? { displayName, choirId: target.choirId } : { admission: "open", choirId: target.choirId, displayName }),
    });
    signal?.throwIfAborted();
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      if (payload?.error === "member_limit_reached") return { kind: "failed", restart: false, message: trialMessage(payload.error) };
      const restart = response.status === 401 || response.status === 403;
      if (restart && target.kind === "guest") await clearGuestSession();
      return { kind: "failed", restart, message: response.status === 403 ? t("admission.removed") : t("admission.joinUnavailable") };
    }
    await clearGuestSession(signal);
    signal?.throwIfAborted();
    return { kind: "enter", choir: { id: target.choirId, name: "", guestAdmissionMode: target.kind === "guest" ? "invite" : "open" } };
  } catch { return { kind: "failed", restart: false, message: t("admission.joinUnavailable") }; }
}

export async function openDriveAdmission(choirId: string, authenticated: boolean, signal: AbortSignal): Promise<DriveEntryResult> {
  const t = getMessages(getCurrentLocale(), "entry");
  try {
    const response = await diagnosticFetch(`/api/guest/choirs/${choirId}`, { signal });
    if (response.status === 404) return { kind: "none" };
    if (!response.ok) return { kind: "failed", message: t("admission.unavailable"), restart: false };
    const admission = await parseDiagnosticResponse(response, guestSessionResponseSchema);
    signal.throwIfAborted();
    if (authenticated && admission.entryKind !== "preview") return { kind: "display-name", choir: admission.choir };
    return enterDrive({ admission: "open", choirId }, authenticated, signal);
  } catch { return { kind: "failed", message: t("admission.unavailable"), restart: false }; }
}

// Wait for a session-creating request to settle before deleting its credential.
// Aborting fetch alone cannot guarantee that the server did not set a cookie.
export async function cancelDriveEntry(pending: Promise<unknown> | null) {
  await pending?.catch(() => undefined);
  await clearGuestSession();
}
