import { connectionOrigins } from "../../shared/public-asset-fetch";
import { isPracticePath } from "./question-link";

// Android senders can put the link in any of the three fields, often alongside
// a title. Never navigate to the supplied URL or carry the rest of the text.
export function receivedPracticePath(fields: unknown[], origin: string) {
  let target: string | undefined;
  for (const field of fields) {
    if (typeof field !== "string") continue;
    for (const word of field.split(/\s+/)) {
      // Titles like BWV:253 are ordinary text. Check URL authorities and unsafe schemes even in prose.
      if (!word.includes("//") && !/\b(?:javascript|vbscript|data|file|blob|intent):/i.test(word)) continue;
      const text = word.replace(/。$/, "");
      const token = text.match(/^[\p{L}\p{N}：]*（(.+)）$/u)?.[1] ?? text.replace(/^[\p{L}\p{N}]*：/u, "");
      if (!/^https?:\/\//i.test(token)) return;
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
