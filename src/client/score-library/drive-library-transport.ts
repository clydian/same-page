import { z } from "zod";
import { driveReadError, isSettingsReadDenied } from "../settings/settings-request";
import { joinDrive, openDriveAdmission } from "../auth/drive-entry";
import type { DriveCapabilities } from "../../shared/drive-permissions";
import { type ChoirSummary } from "../../shared/choirs";
import { driveBootstrapResponseSchema, type ScoreListResponse } from "../../shared/scores";
import { diagnosticFetch, parseDiagnosticResponse } from "../diagnostics/diagnostics";
import type { ScoreFileChange } from "./score-file-change";

// Keep live authority outside the persisted directory capabilities. Falling
// back to local access replaces permissions and drops these flags together.
const bootstrapSchema = driveBootstrapResponseSchema.extend({
  permissions: driveBootstrapResponseSchema.shape.permissions.extend({
    rehearsal: z.object({ canManageExercises: z.boolean(), canArrangeSetlists: z.boolean() }).optional(),
  }),
});
type LiveScores = ScoreListResponse & { permissions: { rehearsal?: z.infer<typeof bootstrapSchema>["permissions"]["rehearsal"] } };

export type DriveLibraryAccess =
  | { kind: "loading"; choir?: ChoirSummary }
  | { kind: "opened"; choir: ChoirSummary; result: LiveScores; isMember: boolean; local?: boolean; placeholder?: boolean; retained?: boolean; rememberedMembership?: boolean; managementVisible?: boolean; rememberedCapabilities?: DriveCapabilities }
  | { kind: "join-required"; choir: ChoirSummary }
  | { kind: "denied"; admissionBlocked?: boolean }
  | { kind: "not-found" }
  | { kind: "failed"; authenticationRequired?: boolean };

type LoadedAccess = Exclude<DriveLibraryAccess, { kind: "loading" }>;

export interface DriveLibraryTransport {
  change(change: ScoreFileChange, signal: AbortSignal): Promise<Response>;
  load(signal: AbortSignal, allowAdmission: boolean, authenticated: boolean): Promise<LoadedAccess>;
  join(displayName: string, signal: AbortSignal): Promise<string | null>;
}

export function driveLibraryTransport(choirId: string): DriveLibraryTransport {
  const bootstrap = async (signal: AbortSignal, authenticated: boolean): Promise<LoadedAccess> => {
    const response = await diagnosticFetch(`/api/choirs/${choirId}/bootstrap`, { signal, headers: { "X-Same-Page-Attachments": "2" } });
    if (!response.ok) {
      const error = await driveReadError(response);
      signal.throwIfAborted();
      if (!isSettingsReadDenied(error)) return { kind: "failed" };
      if (response.status === 404) return { kind: "not-found" };
      if (authenticated && (response.status === 401 || error.code === "authentication_required")) {
        return { kind: "failed", authenticationRequired: true };
      }
      return { kind: "denied", ...(error.code === "membership_requires_admin" ? { admissionBlocked: true } : {}) };
    }
    const payload = await parseDiagnosticResponse(response, bootstrapSchema);
    signal.throwIfAborted();
    return {
      kind: "opened", choir: payload.choir, isMember: payload.permissions.access === "membership",
      result: { scores: payload.scores, storage: payload.storage, permissions: { capabilities: payload.permissions.capabilities, rehearsal: payload.permissions.rehearsal } },
    };
  };
  return {
    change(change, signal) {
      return diagnosticFetch(`/api/choirs/${choirId}/scores/${change.scoreId}`, change.kind === "rename"
        ? { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileName: change.fileName }), signal }
        : { method: "DELETE", signal });
    },
    async load(signal, allowAdmission, authenticated) {
      const first = await bootstrap(signal, authenticated);
      if (!allowAdmission || (first.kind === "denied" && first.admissionBlocked) || !["denied", "not-found"].includes(first.kind)) return first;
      const admission = await openDriveAdmission(choirId, authenticated, signal);
      if (admission.kind === "none") return first;
      if (admission.kind === "failed") return { kind: "failed" };
      if (admission.kind === "display-name") return { kind: "join-required", choir: admission.choir };
      return bootstrap(signal, authenticated);
    },
    async join(displayName, signal) {
      const result = await joinDrive({ kind: "open", choirId }, displayName, signal);
      return result.kind === "failed" ? result.message : null;
    },
  };
}
