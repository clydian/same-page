import { materialDirectorySchema } from "../../shared/drive-materials";
import { diagnosticFetch } from "../diagnostics/diagnostics";

export function materialsPath(choirId: string, folderId?: string) {
  const base = `/choirs/${encodeURIComponent(choirId)}/materials`;
  return folderId ? `${base}/${encodeURIComponent(folderId)}` : base;
}

export function materialFilePath(choirId: string, id: string) {
  return `/api${materialsPath(choirId)}/file/${encodeURIComponent(id)}`;
}

export class MaterialRequestError extends Error {
  constructor(readonly status: number, readonly code?: string) { super("material_request_failed"); }
}

export async function requestMaterial(path: string, options?: RequestInit) {
  const response = await diagnosticFetch(path, { credentials: "include", ...options });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new MaterialRequestError(response.status, body?.error);
  }
  return response;
}

export function loadMaterials(choirId: string, folderId: string | undefined, signal: AbortSignal) {
  const path = `/api${materialsPath(choirId)}${folderId ? `?folder=${encodeURIComponent(folderId)}` : ""}`;
  return requestMaterial(path, { signal }).then(async response => materialDirectorySchema.parse(await response.json()));
}
