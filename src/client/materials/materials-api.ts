import { materialDirectorySchema } from "../../shared/drive-materials";
import { readBody } from "../../shared/read-transport";
import { diagnosticFetch, diagnosticRead } from "../diagnostics/diagnostics";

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

async function requireMaterialResponse(response: Response) {
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new MaterialRequestError(response.status, body?.error);
  }
  return response;
}

export async function requestMaterial(path: string, options?: RequestInit) {
  return requireMaterialResponse(await diagnosticFetch(path, { credentials: "include", ...options }));
}

export async function readMaterialFile(path: string, signal: AbortSignal) {
  const { response, body } = await diagnosticRead(path, { credentials: "include", signal }, readBody);
  await requireMaterialResponse(response);
  if (!body) throw new Error("material_file_unavailable");
  return body;
}

export function loadMaterials(choirId: string, folderId: string | undefined, signal: AbortSignal) {
  const path = `/api${materialsPath(choirId)}${folderId ? `?folder=${encodeURIComponent(folderId)}` : ""}`;
  return requestMaterial(path, { signal }).then(async response => materialDirectorySchema.parse(await response.json()));
}
