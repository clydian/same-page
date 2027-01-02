import { liveQuery } from "dexie";
import { localDatabase } from "./local-database";

export function announcementKeys(owner: string, drive: string) {
  return {
    key: JSON.stringify(["announcements", owner, drive]),
    epoch: JSON.stringify(["announcements", owner, drive, "epoch"]),
  };
}

// The existing announcement fence already advances on every loss of membership.
// Reuse its persisted key so older tabs and current drive reads agree.
export async function membershipEpoch(owner: string, drive: string) {
  return (await localDatabase.system.get(announcementKeys(owner, drive).epoch))?.value ?? "";
}

export const driveDefaultsKey = (owner: string, drive: string) => JSON.stringify(["reading-defaults", owner, drive]);

// Watch the committed drive marker across tabs. An epoch change alone can
// also mean a transition to guest access, which is not a drive denial.
export function watchDriveRevocation(owner: string, drive: string, revoke: () => void) {
  const subscription = liveQuery(async () => {
    if (!await membershipEpoch(owner, drive)) return false;
    return (await localDatabase.driveDirectories.get(JSON.stringify([owner, drive])))?.accessRevoked;
  }).subscribe({
    next: revoked => { if (revoked) revoke(); },
    error: () => {}, // Storage errors cannot establish a denial.
  });
  return () => subscription.unsubscribe();
}

// Run inside the same workspace transaction as the membership change. Keep
// this fence across re-admission so pre-removal responses stay invalid.
export async function revokeAnnouncements(owner: string, drive: string) {
  const { key, epoch } = announcementKeys(owner, drive);
  await localDatabase.system.delete(key);
  await localDatabase.system.put({ key: epoch, value: crypto.randomUUID() });
}
