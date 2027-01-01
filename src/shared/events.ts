export const replies = ["yes", "no", "maybe"] as const;
export const marks = ["present", "late", "excused", "absent"] as const;
export type Mark = (typeof marks)[number] | null;
export type Reply = (typeof replies)[number] | null;
export type Person = { member: string; name: string };
export type Resource = {
  id: string;
  name: string;
  kind: string;
  parent: string | null;
  setlist: number;
  score: string | null;
};
export type Participant = Person & { mark: Mark; reply: Reply; version: number };
export const presets = ["rehearsal", "concert", "meeting", "exchange", "other"] as const;
export type Details = {
  title: string;
  category: string;
  preset?: (typeof presets)[number];
  place: string;
  note: string;
  zone: string;
  rsvp: boolean;
  attendance: boolean;
  invite: string[] | null;
  resources: string[];
};
export type Occurrence = { starts: number; ends: number };
export type DriveEvent = Details &
  Occurrence & {
    id: string;
    series: string;
    cancelled: number;
    completed: number;
    revision: number;
    people: Participant[];
  };
export type RecentEvent = Pick<DriveEvent, "id" | "starts" | "ends" | "title" | "place"> & {
  // Absent on cached cards from older Workers.
  actor?: string;
  revision?: number;
  reply: Reply | "waiting";
};
export type RecentSchedule = { event: RecentEvent | null; refreshAt: number | null };
export type Schedule = {
  actor: string;
  edit: boolean;
  take: boolean;
  events: DriveEvent[];
  members: Person[];
  resources: Resource[];
};
export type MarkChange = {
  action: "mark";
  id: string;
  revision: number;
  member: string;
  version: number;
  mark: Mark;
  op: string;
};
