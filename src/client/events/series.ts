import type { DriveEvent } from "../../shared/events";

export function laterRevisions(event: DriveEvent, events: DriveEvent[], now = 0) {
  return events
    .filter((e) => e.series === event.series && e.starts > event.starts && e.starts > now && !e.cancelled)
    .map(({ id, revision }) => ({ id, revision }));
}
