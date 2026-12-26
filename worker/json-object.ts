import type { HonoRequest } from "hono";

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function readJsonObject(request: HonoRequest) {
  const value = await request.json().catch(() => null);
  return isJsonObject(value) ? value : null;
}
