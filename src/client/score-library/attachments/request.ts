import { diagnosticFetch, diagnosticRead } from "../../diagnostics/diagnostics";

function attachmentOptions(init?: RequestInit) {
  const headers = new Headers(init?.headers);
  headers.set("X-Same-Page-Attachments", "2");
  return { ...init, headers };
}

export function attachmentFetch(input: string, init?: RequestInit) {
  return diagnosticFetch(input, attachmentOptions(init));
}

export function attachmentRead<T>(path: string, init: RequestInit, consume: (response: Response, signal: AbortSignal) => Promise<T>) {
  return diagnosticRead(path, attachmentOptions(init), consume);
}
