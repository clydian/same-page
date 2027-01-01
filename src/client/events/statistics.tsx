import { CalendarDays, ChevronDown, Download } from "lucide-react";
import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import type { DriveEvent } from "../../shared/events";
import { useCompactLayout } from "../platform/use-compact-layout";
import { useLabels } from "./labels";
import { categoryKey, report, download, day } from "./report";
export function Statistics({
  labels,
  events,
  root,
  now,
  exportable,
}: {
  labels: Map<string, string>;
  events: DriveEvent[];
  root: string;
  now: number;
  exportable: boolean;
}) {
  const t = useLabels();
  const year = new Date(now).getFullYear();
  const compact = useCompactLayout();
  const [expanded, setExpanded] = useState<string>();
  const [period, setPeriod] = useState(String(year));
  const [from, setFrom] = useState(year + "-01-01"),
    [to, setTo] = useState(year + "-12-31");
  const { held, categories, rows } = report(events, from, to, now);
  const years = [...new Set([year, year - 1, ...events.map((e) => Number(day(e.starts, e.zone).slice(0, 4)))])].sort(
    (a, b) => b - a,
  );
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
    ...Array.from(categories.keys(), (key) => labels.get(key)!),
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
      r.records.some(({ event }) => categoryKey(event) === k && event.completed) ? (r.counts.get(k) ?? 0) : "",
    ),
  ]);
  function records(row: (typeof rows)[number]) {
    return row.records.map(({ event, mark }) => (
      <Link key={event.id} className="ev-bar" to={root + "/" + event.id}>
        {day(event.starts, event.zone)} · {event.title}
        <span>{event.completed ? t[mark ?? "unknown"] : t.count}</span>
      </Link>
    ));
  }
  function toggle(id: string) {
    setExpanded((current) => (current === id ? undefined : id));
  }
  return (
    <>
      <div className="ev-bar">
        <label className="ev-year">
          <CalendarDays size={18} aria-hidden="true" />
          {t.year}
          <select
            value={period}
            onChange={({ target: { value } }) => {
              setPeriod(value);
              if (value !== "custom") {
                setFrom(value + "-01-01");
                setTo(value + "-12-31");
              }
            }}
          >
            {years.map((y) => (
              <option key={y}>{y}</option>
            ))}
            <option value="custom">{t.custom}</option>
          </select>
        </label>
        {exportable && (
          <button
            className="text-button"
            onClick={() =>
              download([
                [t.from, from, t.to, to],
                [t.category, t.total],
                ...Array.from(categories, ([key, n]) => [labels.get(key)!, n]),
                [],
                columns,
                ...matrix,
                [],
                [t.date, t.name, t.category, t.member, t.rsvp, t.record],
                ...held.flatMap((e) =>
                  e.people.map((p) => [
                    day(e.starts, e.zone),
                    e.title,
                    labels.get(categoryKey(e))!,
                    p.name,
                    e.rsvp ? t[p.reply ?? "waiting"] : "",
                    e.attendance ? (e.completed ? t[p.mark ?? "unknown"] : t.count) : "",
                  ]),
                ),
              ])
            }
          >
            <Download size={17} aria-hidden="true" />
            {t.csv}
          </button>
        )}
      </div>

      {period === "custom" && (
        <div className="ev-times ev-range">
          <label>
            {t.from}
            <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label>
            {t.to}
            <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
      )}
      <details className="ev-totals">
        <summary>
          <strong>
            {t.total} <b>{held.length}</b>
            <ChevronDown size={16} aria-hidden="true" />
          </strong>
          {Array.from(categories, ([name, n]) => (
            <span key={name}>
              {labels.get(name)} <b>{n}</b>
            </span>
          ))}
        </summary>
        {held.map((e) => (
          <Link key={e.id} className="ev-bar" to={root + "/" + e.id}>
            {day(e.starts, e.zone)} · {e.title}
            <span>{labels.get(categoryKey(e))}</span>
          </Link>
        ))}
      </details>
      {rows.length > 0 && (
        <>
          {compact ? (
            rows.map((row, i) => (
              <section key={row.id} className="ev-stat-member">
                <button className="ev-bar" aria-expanded={expanded === row.id} onClick={() => toggle(row.id)}>
                  <strong>{row.name || "—"}</strong>
                  <span>
                    {t.attended} {row.attended}
                  </span>
                  <span>
                    {t.rate} {matrix[i][2] || "—"}
                  </span>
                </button>
                {expanded === row.id && (
                  <>
                    <div className="ev-options">
                      {columns.slice(3).map((label, j) => (
                        <span key={j}>
                          {label} <b>{matrix[i][j + 3] === "" ? "—" : matrix[i][j + 3]}</b>
                        </span>
                      ))}
                    </div>
                    {records(row)}
                  </>
                )}
              </section>
            ))
          ) : (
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
                  {rows.map((row, i) => (
                    <Fragment key={row.id}>
                      <tr>
                        <th scope="row">
                          <button aria-expanded={expanded === row.id} onClick={() => toggle(row.id)}>
                            {row.name || "—"}
                          </button>
                        </th>
                        {matrix[i].slice(1).map((value, j) => (
                          <td key={j}>{value === "" ? "—" : value}</td>
                        ))}
                      </tr>
                      {expanded === row.id && (
                        <tr>
                          <td colSpan={columns.length}>{records(row)}</td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="ev-note">{t.rule}</p>
        </>
      )}
    </>
  );
}
