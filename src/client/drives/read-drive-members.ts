import { managedMembershipsSchema } from "../../shared/lifecycle";
import { denyDriveInfo, saveSettingsSummary } from "./drive-usage-summary";
import { driveReadError, isSettingsReadDenied } from "../settings/settings-request";
import { diagnosticFetch, parseDiagnosticResponse } from "../diagnostics/diagnostics";

export type PermissionLayer = { slot: string; name: string; paused?: number };

export async function readDriveMembers(owner: string, choirId: string, name: string, signal: AbortSignal) {
  signal.throwIfAborted();
  // Reject a denial immediately. Hold transient failures until both reads
  // settle so a network error cannot mask the other endpoint's denial.
  const read = (path: string) => diagnosticFetch(`/api/choirs/${choirId}/${path}`, { signal }).then(async response => {
    if (response.ok) return response;
    const error = await driveReadError(response);
    if (isSettingsReadDenied(error)) {
      if (owner !== "guest") void denyDriveInfo(owner, choirId, signal).catch(() => undefined);
      throw error;
    }
    return { error };
  }, (error: unknown) => ({ error }));
  const [members, definitions] = await Promise.all([read("memberships?credits=1&rehearsal=1&events=1&announcements=1"), read("permission-layers")]);
  if ("error" in members) throw members.error;
  if ("error" in definitions) throw definitions.error;
  const next = await parseDiagnosticResponse(members, managedMembershipsSchema);
  const layers = (await definitions.json()).layers as PermissionLayer[];
  if (owner !== "guest") {
    const active = next.memberships.filter(member => member.status === "active");
    // Display names are user supplied. Omit email-like names from the offline copy.
    const memberNames = active.map(member => member.displayName).filter(label => !label.includes("@"));
    void saveSettingsSummary(owner, choirId, name, { memberCount: active.length, memberNames }, signal).catch(() => undefined);
  }
  return { next, layers };
}
