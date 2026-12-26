export class SettingsRequestError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super("settings_request_failed");
  }
}

export async function settingsResponse(response: Response) {
  if (!response.ok) throw new SettingsRequestError(response.status);
  return response.json() as Promise<unknown>;
}

// These responses invalidate remembered display data for this endpoint.
export function isSettingsReadDenied(error: unknown): error is SettingsRequestError & { status: 401 | 403 | 404 } {
  return error instanceof SettingsRequestError && [401, 403, 404].includes(error.status);
}

// Preserve transport status for callers without treating it as a denial.
export class DriveReadUnavailableError extends Error {
  constructor(readonly status: number) { super("drive_read_unavailable"); }
}

// Only use for read endpoints with JSON errors. Proxies also send 401/403/404,
// but cannot confirm a change to membership or deletion of a saved item.
export async function driveReadError(response: Response) {
  const { status } = response;
  if (![401, 403, 404].includes(status)) return new SettingsRequestError(status);
  const body = await response.json().catch(() => null) as { error?: unknown } | null;
  const code = typeof body?.error === "string" ? body.error : undefined;
  return confirmedDriveDenial(status, code) ? new SettingsRequestError(status, code) : new DriveReadUnavailableError(status);
}

export function confirmedDriveDenial(status: number, code?: string) {
  return status === 404
    ? code === "not_found" || code === "question_not_found" || code === "question_version_not_found" ||
      code === "question_score_not_found" || code === "attachment_not_found"
    : (status === 401 || status === 403) && (code === "forbidden" || code === "identity_changed" || code === "unauthorized" ||
      code === "authentication_required" || code === "membership_requires_admin" || code === "permission_denied");
}
