import { createDriveHref, type ReaderLoginIntent } from "./login-return";
import { isPracticePath } from "../sight-singing/question-link";

export function loginReturn(search: string): { target: string; reader?: ReaderLoginIntent; practice?: boolean } | null {
  const params = new URLSearchParams(search);
  const target = params.get("returnTo");
  if (!target) return null;
  // The destination must be a known internal route. Reader intent never grants access.
  if (isPracticePath(target)) return { target, practice: true };
  if (target === createDriveHref || /^\/admin(?:\/scores\/[a-zA-Z0-9-]+)?$/.test(target)) return { target };
  if (!/^\/choirs\/[a-zA-Z0-9-]+(?:\/(?:scores\/[a-zA-Z0-9-]+|preferences))?$/.test(target)) return null;
  if (!target.includes("/scores/")) return { target };
  const page = Number(params.get("page"));
  const action = params.get("action");
  return {
    target,
    reader: {
      page: Number.isSafeInteger(page) && page > 0 ? page : undefined,
      panel: params.get("panel") === "layers" ? "layers" : undefined,
      action: action === "annotate" || action === "open" ? action : undefined,
    },
  };
}
