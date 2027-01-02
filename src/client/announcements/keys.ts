import { localDatabase } from "../platform/local-database";

export function announcementKeys(owner: string, drive: string) {
  return {
    key: JSON.stringify(["announcements", owner, drive]),
    epoch: JSON.stringify(["announcements", owner, drive, "epoch"]),
  };
}

// Run inside the same workspace transaction as the membership change. Keep
// this fence across re-admission so pre-removal responses stay invalid.
export async function revokeAnnouncements(owner: string, drive: string) {
  const { key, epoch } = announcementKeys(owner, drive);
  await localDatabase.system.delete(key);
  await localDatabase.system.put({ key: epoch, value: crypto.randomUUID() });
}
