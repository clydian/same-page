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
  return (await readMaterialContent(path, signal)).body;
}

export async function readMaterialContent(path: string, signal: AbortSignal, owner?: string) {
  const { response, body } = await diagnosticRead(path, { credentials: "include", signal, headers: materialOwnerHeader(owner) }, readBody);
  await requireMaterialResponse(response);
  if (!body) throw new Error("material_file_unavailable");
  return { response, body };
}

export function materialOwnerHeader(owner?: string) { return owner ? { "X-Same-Page-Owner-User-Id": owner } : undefined; }

export function loadMaterials(choirId: string, folderId: string | undefined, signal: AbortSignal, owner?: string) {
  const path = `/api${materialsPath(choirId)}${folderId ? `?folder=${encodeURIComponent(folderId)}` : ""}`;
  return requestMaterial(path, { signal, headers: materialOwnerHeader(owner) }).then(async response => materialDirectorySchema.parse(await response.json()));
}
