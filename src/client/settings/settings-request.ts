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
export function isSettingsReadDenied(error: unknown) {
  return error instanceof SettingsRequestError && [401, 403, 404].includes(error.status);
}

// A proxy can also return a 403/404. Only the API's explicit denial should
// discard a previously verified drive summary.
export async function driveReadError(response: Response) {
  const error = new SettingsRequestError(response.status);
  if (!isSettingsReadDenied(error)) return error;
  const body = await response.json().catch(() => null) as { error?: unknown } | null;
  return body?.error === "forbidden" || body?.error === "identity_changed" || body?.error === "unauthorized"
    ? error : new Error("drive_read_unavailable");
}
