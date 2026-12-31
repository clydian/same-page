import { useState } from "react";
import { Link } from "react-router-dom";
import type { DriveEvent } from "../../shared/events";
import { useLabels } from "./labels";
import { report, download, day } from "./report";
export function Statistics({
  events,
  root,
  now,
  exportable,
}: {
  events: DriveEvent[];
  root: string;
  now: number;
  exportable: boolean;
}) {
  const t = useLabels();
  const year = new Date(now).getFullYear();
  const [from, setFrom] = useState(year + "-01-01"),
    [to, setTo] = useState(year + "-12-31");
  const { held, categories, rows } = report(events, from, to, now);
  const years = [...new Set([year, year - 1, ...events.map((e) => Number(day(e.starts, e.zone).slice(0, 4)))])].sort(
    (a, b) => b - a,
  );
  const current = years.find((y) => from === y + "-01-01" && to === y + "-12-31");
  const columns = [
    t.member,
    t.attended,
    t.rate,
    t.present,
    t.late,
    t.excused,
    t.absent,
    t.unknown,
    t.count,
    ...categories.keys(),
  ];
  const matrix = rows.map((r) => [
    r.name || "—",
    r.attended,
    r.rate === null ? "" : (r.rate * 100).toFixed(1) + "%",
    r.present,
    r.late,
    r.excused,
    r.absent,
    r.unknown,
    r.pending,
    ...Array.from(categories.keys(), (k) =>
      r.records.some(({ event }) => event.category === k && event.completed) ? (r.counts.get(k) ?? 0) : "",
    ),
  ]);
  return (
    <>
      <div className="ev-times ev-range">
        <label>
          {t.year}
          <select
            value={current ?? ""}
            onChange={(e) => {
              setFrom(e.target.value + "-01-01");
              setTo(e.target.value + "-12-31");
            }}
          >
            <option disabled value="">
              —
            </option>
            {years.map((y) => (
              <option key={y}>{y}</option>
            ))}
          </select>
        </label>
        <label>
          {t.from}
          <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          {t.to}
          <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      <div className="ev-bar">
        <h2>
          {t.total} · {held.length}
        </h2>
        {exportable && (
          <button
            onClick={() =>
              download([
                [t.from, from, t.to, to],
                [t.category, t.total],
                ...Array.from(categories),
                [],
                columns,
                ...matrix,
                [],
                [t.date, t.name, t.category, t.member, t.rsvp, t.record],
                ...held.flatMap((e) =>
                  e.people.map((p) => [
                    day(e.starts, e.zone),
                    e.title,
                    e.category,
                    p.name,
                    e.rsvp ? t[p.reply ?? "waiting"] : "",
                    e.attendance ? (e.completed ? t[p.mark ?? "unknown"] : t.count) : "",
                  ]),
                ),
              ])
            }
          >
            {t.csv}
          </button>
        )}
      </div>
      <div className="ev-options">
        {Array.from(categories, ([name, n]) => (
          <span key={name}>
            {name} <b>{n}</b>
          </span>
        ))}
      </div>
      {rows.length > 0 && (
        <>
          <p className="ev-note">{t.rule}</p>
          <div className="ev-table">
            <table>
              <thead>
                <tr>
                  {columns.map((c, i) => (
                    <th scope="col" key={i}>
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.id}>
                    {matrix[i].map((v, j) =>
                      j === 0 ? (
                        <th key={j} scope="row">
                          <a
                            href={"#member-" + r.id}
                            onClick={() => document.getElementById("member-" + r.id)?.setAttribute("open", "")}
                          >
                            {v}
                          </a>
                        </th>
                      ) : (
                        <td key={j}>{v === "" ? "—" : v}</td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.map((r, i) => (
            <details key={r.id} id={"member-" + r.id}>
              <summary>
                {r.name || "—"} · {t.attended} {r.attended}
                {r.pending > 0 ? " · " + t.count + " " + r.pending : ""}
              </summary>
              <div className="ev-options">
                {columns.slice(2).map((label, j) => (
                  <span key={j}>
                    {label} <b>{matrix[i][j + 2] === "" ? "—" : matrix[i][j + 2]}</b>
                  </span>
                ))}
              </div>
              {r.records.map(({ event: e, mark }) => (
                <Link key={e.id} className="ev-bar" to={root + "/" + e.id}>
                  {day(e.starts, e.zone)} · {e.title}
                  <span>{e.completed ? t[mark ?? "unknown"] : t.count}</span>
                </Link>
              ))}
            </details>
          ))}
        </>
      )}
      <details>
        <summary>
          {t.total} · {held.length}
        </summary>
        {held.map((e) => (
          <Link className="ev-bar" key={e.id} to={root + "/" + e.id}>
            {day(e.starts, e.zone)} · {e.title}
            <span>{e.category}</span>
          </Link>
        ))}
      </details>
    </>
  );
}
