import { driveManagementSchema } from "../../shared/drive-management";
import { parseDiagnosticResponse } from "../diagnostics/diagnostics";
import { driveReadError, isSettingsReadDenied } from "../settings/settings-request";
import { denyDriveInfo, saveSettingsSummary } from "./drive-usage-summary";

export async function parseDriveOverview(response: Response, owner: string | null, choirId: string, signal: AbortSignal) {
  const overview = response.ok ? await parseDiagnosticResponse(response, driveManagementSchema) : null;
  const error = response.ok ? null : await driveReadError(response);
  if (owner && owner !== "guest" && (overview?.isMember === false || isSettingsReadDenied(error))) {
    void denyDriveInfo(owner, choirId, signal).catch(() => undefined);
  }
  if (!overview) throw error;
  if (owner && owner !== "guest" && overview.isMember) {
    const { guestAdmissionMode, layers } = overview;
    void saveSettingsSummary(owner, choirId, overview.name, { guestAdmissionMode, layers }, signal).catch(() => undefined);
  }
  return overview;
}
