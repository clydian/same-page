import { useEffect } from "react";
import type { DriveLibraryAccess } from "./drive-library-transport";

const prefix = "same-page:last-drive:";

export function readLastDrive(userId: string) {
  try { return window.localStorage.getItem(prefix + userId); } catch { return null; }
}
export function rememberLastDrive(userId: string, choirId: string) {
  try { window.localStorage.setItem(prefix + userId, choirId); } catch { /* Optional navigation state. */ }
}
export function forgetLastDrive(userId: string, choirId: string) {
  if (readLastDrive(userId) !== choirId) return;
  try { window.localStorage.removeItem(prefix + userId); } catch { /* Optional navigation state. */ }
}
export function useRememberOpenedDrive(userId: string | null | undefined, choirId: string, access: DriveLibraryAccess) {
  useEffect(() => {
    if (!userId) return;
    if (access.kind === "opened" && !access.choir.isPreviewEntry && (access.isMember || access.rememberedMembership)) rememberLastDrive(userId, choirId);
    if (access.kind === "denied" || access.kind === "not-found" || (access.kind === "opened" && access.retained)) forgetLastDrive(userId, choirId);
  }, [access, userId, choirId]);
}
