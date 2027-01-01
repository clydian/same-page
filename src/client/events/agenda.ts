import type { DriveEvent, RecentEvent, Schedule } from "../../shared/events";
import { useEffect, useState } from "react";

export function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const update = () => setNow(Date.now());
    const timer = setInterval(update, 10000);
    window.addEventListener("focus", update);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", update);
    };
  }, []);
  return now;
}

// Project only confirmed card fields. Never promote a partial update to the
// revision used for editing, marking attendance or reporting.
export function displaySchedule(data: Schedule, card?: RecentEvent | null): Schedule {
  if (!card || card.actor !== data.actor || card.revision == null) return data;
  const event = data.events.find((e) => e.id === card.id);
  if (!event || event.cancelled || event.revision > card.revision) return data;
  const { starts, ends, title, place, reply } = card;
  const people = reply && event.rsvp
    ? event.people.map((p) => p.member === data.actor ? { ...p, reply: reply === "waiting" ? null : reply } : p)
    : event.people;
  const updated = { ...event, starts, ends, title, place, people };
  const events = data.events.map((e) => e === event ? updated : e);
  if (starts !== event.starts) events.sort((a, b) => a.starts - b.starts);
  return { ...data, events };
}

export function nearest(events: DriveEvent[], now: number) {
  let current: DriveEvent | undefined, next: DriveEvent | undefined, past: DriveEvent | undefined;
  for (const e of events) {
    if (e.cancelled) continue;
    if (e.ends <= now) {
      if (!past || past.ends < e.ends) past = e;
    } else if (e.starts <= now) {
      if (!current || current.starts < e.starts) current = e;
    } else if (!next || e.starts < next.starts) next = e;
  }
  return current ?? next ?? past;
}

// Resolve on render so returning to an open calendar after travel picks up the device zone.
export const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function eventDate(event: Pick<DriveEvent, "starts">, locale: string, now: number, timeZone?: string) {
  const date = new Date(event.starts);
  const year = new Intl.DateTimeFormat(locale, { timeZone, year: "numeric" });
  return date.toLocaleDateString(locale, {
    year: year.format(now) === year.format(date) ? undefined : "numeric",
    month: "short",
    day: "numeric",
    weekday: "short",
    timeZone,
    timeZoneName: timeZone ? "long" : undefined,
  });
}

export function eventTimes(e: Pick<DriveEvent, "starts" | "ends">, locale: string, timeZone?: string) {
  const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone });
  const date = new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric", timeZone });
  const start = clock.format(e.starts), end = clock.format(e.ends);
  const endDay = date.format(e.ends);
  if (date.format(e.starts) !== endDay) return [start, endDay + " " + end];
  // A fall-back hour can otherwise read as 01:30 – 01:30.
  if (end <= start && e.ends - e.starts >= 60000) {
    const offset = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit", minute: "2-digit", timeZone, timeZoneName: "shortOffset",
    });
    return [offset.format(e.starts), offset.format(e.ends)];
  }
  return [start, end];
}
