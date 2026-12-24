import { connectionOrigins } from "../../shared/public-asset-fetch";
import { isPracticePath } from "./question-link";

// Android senders can put the link in any of the three fields, often alongside
// a title. Never navigate to the supplied URL or carry the rest of the text.
export function receivedPracticePath(fields: unknown[], origin: string) {
  let target: string | undefined;
  for (const field of fields) {
    if (typeof field !== "string") continue;
    for (const token of field.split(/\s+/)) {
      if (!/^https?:\/\//i.test(token)) continue;
      let url: URL;
      try { url = new URL(token); } catch { return; }
      if (url.origin !== origin && !Object.values(connectionOrigins).includes(url.origin)) return;
      // Reject credentials, fragments and paths normalized by the URL parser.
      if (token !== url.origin + url.pathname + url.search) return;
      const path = url.pathname.replace(/^\/app\//, "/") + url.search;
      if (!isPracticePath(path) || (target && target !== path)) return;
      target = path;
    }
  }
  return target;
}

export function isShareFallback(search: string) {
  return search === "?share=invalid" || search === "?share=paste";
}
