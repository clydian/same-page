import { materialDirectorySchema } from "../../shared/drive-materials";
import { readBody } from "../../shared/read-transport";
import { confirmedDriveDenial, driveReadError, isSettingsReadDenied } from "../settings/settings-request";
import { diagnosticFetch, diagnosticRead } from "../diagnostics/diagnostics";

export function materialsPath(choirId: string, folderId?: string) {
  const base = `/choirs/${encodeURIComponent(choirId)}/materials`;
  return folderId ? `${base}/${encodeURIComponent(folderId)}` : base;
}

export function materialFilePath(choirId: string, id: string) {
  return `/api${materialsPath(choirId)}/file/${encodeURIComponent(id)}`;
}

export class MaterialRequestError extends Error {
  constructor(readonly status: number, readonly code?: string, readonly membershipRevoked = false) { super("material_request_failed"); }
  get confirmedDenial() { return confirmedDriveDenial(this.status, this.code); }
}

function materialError(response: Response, code?: string) {
  return new MaterialRequestError(response.status, code,
    response.status === 403 && code === "forbidden" && response.headers.get("X-Same-Page-Membership") === "revoked");
}

async function requireMaterialResponse(response: Response) {
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw materialError(response, body?.error);
  }
  return response;
}

export async function requestMaterial(path: string, options?: RequestInit) {
  const response = await diagnosticFetch(path, { credentials: "include", ...options });
  // HEAD cannot carry a business error. Block this preview, but let the
  // directory finish verifying membership and deletion independently.
  if (options?.method === "HEAD" && !response.ok) throw new MaterialRequestError(response.status);
  return requireMaterialResponse(response);
}

export async function readMaterialContent(path: string, signal: AbortSignal, owner?: string) {
  const { response, body } = await diagnosticRead(path, { credentials: "include", signal, headers: materialOwnerHeader(owner) }, readBody);
  await requireMaterialResponse(response);
  if (!body) throw new Error("material_file_unavailable");
  return { response, body };
}

export function materialOwnerHeader(owner?: string) { return owner ? { "X-Same-Page-Owner-User-Id": owner } : undefined; }

export async function loadMaterials(choirId: string, folderId: string | undefined, signal: AbortSignal, owner?: string) {
  const path = `/api${materialsPath(choirId)}${folderId ? `?folder=${encodeURIComponent(folderId)}` : ""}`;
  const response = await diagnosticFetch(path, { credentials: "include", signal, headers: materialOwnerHeader(owner) });
  if (!response.ok) {
    const error = await driveReadError(response);
    if (isSettingsReadDenied(error)) throw materialError(response, error.code);
    throw error;
  }
  return materialDirectorySchema.parse(await response.json());
}
