import type { DriveEvent, Mark } from "../../shared/events";

export function day(time: number, zone: string) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    time,
  );
}
export function categoryKey(event: DriveEvent) {
  return event.preset ?? "custom:" + event.category;
}
export function attended(mark: Mark) {
  return mark === "present" || mark === "late";
}
export function report(events: DriveEvent[], from: string, to: string, now: number) {
  const held = events.filter(
    (e) => !e.cancelled && e.ends <= now && day(e.starts, e.zone) >= from && day(e.starts, e.zone) <= to,
  );
  const categories = new Map<string, number>();
  const people = new Map<
    string,
    { name: string; counts: Map<string, number>; records: { event: DriveEvent; mark: Mark }[] }
  >();
  for (const event of held) {
    const key = categoryKey(event);
    categories.set(key, (categories.get(key) ?? 0) + 1);
    if (!event.attendance) continue;
    for (const p of event.people) {
      if (!people.has(p.member)) people.set(p.member, { name: p.name, counts: new Map(), records: [] });
      const row = people.get(p.member)!;
      row.name = p.name;
      row.records.push({ event, mark: p.mark });
      if (event.completed && attended(p.mark))
        row.counts.set(key, (row.counts.get(key) ?? 0) + 1);
    }
  }
  return {
    held,
    categories,
    rows: Array.from(people, ([id, row]) => {
      const count = (value: Mark) => row.records.filter((r) => r.event.completed && r.mark === value).length;
      const present = count("present"),
        late = count("late"),
        absent = count("absent"),
        unknown = count(null);
      const pending = row.records.filter((r) => !r.event.completed).length;
      const attended = present + late,
        total = attended + absent;
      return {
        ...row,
        id,
        present,
        late,
        absent,
        excused: count("excused"),
        unknown,
        pending,
        attended,
        rate: total && !pending && !unknown ? attended / total : null,
      };
    }),
  };
}
export function download(rows: (number | string)[][]) {
  const csv = rows
    .map((row) =>
      row
        .map((v) => {
          const s = String(v);
          return '"' + (/^[\s]*[=+@-]/.test(s) ? "'" : "") + s.replaceAll('"', '""') + '"';
        })
        .join(","),
    )
    .join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  a.download = "events.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
