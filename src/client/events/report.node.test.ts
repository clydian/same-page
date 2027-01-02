import { expect, it } from "vitest";
import type { DriveEvent } from "../../shared/events";
import { displaySchedule, nearest } from "./agenda";
import { report } from "./report";

const rehearsal: DriveEvent = {
  id: "a",
  series: "a",
  revision: 0,
  starts: Date.UTC(2026, 0, 5),
  ends: Date.UTC(2026, 0, 5, 2),
  title: "A",
  category: "排练",
  preset: "rehearsal",
  zone: "UTC",
  place: "",
  note: "",
  invite: null,
  resources: [],
  cancelled: 0,
  completed: 1,
  rsvp: true,
  attendance: true,
  people: [{ name: "Former", member: "1", mark: "late", reply: "yes", version: 1 }],
};

it("prefers in-progress, then upcoming, then last ended events and ignores cancellations", () => {
  const now = rehearsal.starts;
  const upcoming = { ...rehearsal, starts: now + 60, ends: now + 90 };
  const previous = { ...rehearsal, starts: now - 60, ends: now - 10 };
  const cancelled = { ...rehearsal, cancelled: 1 };
  expect(nearest([previous, upcoming, rehearsal], now)).toBe(rehearsal);
  expect(nearest([previous, upcoming, cancelled], now)).toBe(upcoming);
  expect(nearest([previous, cancelled], now)).toBe(previous);
  expect(nearest([cancelled], now)).toBeUndefined();
});

it("counts ended events independently from confirmed participation and withholds incomplete rates", () => {
  const waiting = {
    ...rehearsal,
    id: "b",
    category: "Rehearsal",
    completed: 0,
    people: [{ ...rehearsal.people[0], mark: null }],
  };
  const meeting = { ...waiting, id: "c", category: "rehearsal", preset: undefined, attendance: false, rsvp: false };
  const result = report(
    [rehearsal, waiting, meeting, { ...rehearsal, id: "d", cancelled: 1 }],
    "2026-01-01",
    "2026-12-31",
    Date.UTC(2027, 0, 1),
  );
  expect(result.held).toHaveLength(3);
  expect([...result.categories]).toEqual([
    ["rehearsal", 2],
    ["custom:rehearsal", 1],
  ]);
  expect(result.rows[0]).toMatchObject({ attended: 1, late: 1, absent: 0, pending: 1, unknown: 0, rate: null });
  expect([...result.rows[0].counts]).toEqual([["rehearsal", 1]]);
});

it("projects a newer Home card without granting a newer write revision or restoring cancelled events", () => {
  const data = { actor: "1", events: [rehearsal], members: [], resources: [], edit: false, take: false };
  const card = { actor: "1", id: "a", revision: 1, title: "B", starts: 100, ends: 200, place: "Hall", reply: "no" } as const;
  const display = displaySchedule(data, card);
  expect(display.events[0]).toMatchObject({
    title: "B", starts: 100, ends: 200, place: "Hall", revision: 0, people: [{ reply: "no", mark: "late", version: 1 }],
  });
  expect(data.events[0]).toMatchObject({ title: "A", place: "", people: [{ reply: "yes" }] });
  expect(displaySchedule(data, { ...card, actor: "other" })).toBe(data);
  expect(displaySchedule(data, { ...card, id: "missing" })).toBe(data);
  expect(displaySchedule(data, { ...card, revision: undefined })).toBe(data);
  for (const event of [{ ...rehearsal, revision: 2 }, { ...rehearsal, cancelled: 1 }]) {
    expect(displaySchedule({ ...data, events: [event] }, card).events[0]).toBe(event);
  }
});
