import type { DriveEvent } from "../../shared/events";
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

export function eventDate(event: DriveEvent, locale: string, now: number) {
  const date = new Date(event.starts);
  const timeZone = event.zone;
  const year = new Intl.DateTimeFormat(locale, { timeZone, year: "numeric" });
  return date.toLocaleDateString(locale, {
    year: year.format(now) === year.format(date) ? undefined : "numeric",
    month: "short",
    day: "numeric",
    weekday: "short",
    timeZone,
  });
}
export const eventTimes = (e: DriveEvent) =>
  [e.starts, e.ends].map((ms) =>
    new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: e.zone }),
  );
