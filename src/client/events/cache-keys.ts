// Both keys share the authenticated owner's existing logout cleanup prefix.
export function eventCacheKeys(owner: string, drive: string): [string, string] {
  return [JSON.stringify(["events", owner, drive]), JSON.stringify(["events", owner, drive, "recent"])];
}
