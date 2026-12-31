import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { marks, replies, type DriveEvent } from "../../shared/events";
import { useSchedule } from "./use-schedule";
import { Editor } from "./editor";
import { Statistics } from "./statistics";
import { laterRevisions } from "./series";
import { categoryKey } from "./report";
import { categoryLabel, useLabels } from "./labels";
import { readerHref } from "../reader/reader-entry";
import "./events.css";

const date = (e: DriveEvent) =>
  new Date(e.starts).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    weekday: "short",
    timeZone: e.zone,
  });
const time = (e: DriveEvent) =>
  [e.starts, e.ends]
    .map((ms) =>
      new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: e.zone }),
    )
    .join("–");

export default function Events({
  userId,
  choirId,
  eventId,
  writable,
}: {
  userId: string;
  choirId: string;
  eventId?: string;
  writable: boolean;
}) {
  const t = useLabels(),
    nav = useNavigate();
  const root = "/choirs/" + encodeURIComponent(choirId) + "/events";
  const { data, queue, issue, refresh, busy, mark, save, forget, conflicts } = useSchedule(userId, choirId, writable);
  const [category, filter] = useState(""),
    [search, find] = useState(""),
    [cancelBatch, setCancelBatch] = useState<{ id: string; revision: number; following: ReturnType<typeof laterRevisions> }>();
  const [editing, edit] = useState<string>(),
    [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10000);
    return () => clearInterval(timer);
  }, []);
  const [previous, setPrevious] = useState(eventId);
  if (previous !== eventId) {
    setPrevious(eventId);
    find("");
    setCancelBatch(undefined);
    edit(undefined);
  }
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [eventId]);
  const disabled = busy || !writable;
  const status = (
    <>
      {issue && (
        <p role="alert">
          {t[issue]} <button onClick={refresh}>{t.retry}</button>
        </p>
      )}
      {queue.length > 0 && data?.take && (
        <p role="status">
          {t.pending} · {queue.length}{" "}
          {Array.from(new Set(queue.map((q) => q.id))).map((id) => {
            const target = data.events.find((e) => e.id === id);
            return target && id !== eventId ? (
              <Link key={id} to={root + "/" + id}>
                {target.title} ›{" "}
              </Link>
            ) : null;
          })}
        </p>
      )}
    </>
  );
  if (!data)
    return (
      <main className="ev">
        {status}
        {!issue && (writable ? "…" : <button onClick={refresh}>{t.retry}</button>)}
      </main>
    );
  const { events, actor, take } = data;
  const event = events.find((e) => e.id === eventId);
  const categories = new Map(events.map((e) => [categoryKey(e), categoryLabel(e, t)]));
  const list = events.filter((e) => !category || categoryKey(e) === category);
  const tabs = ["upcoming", "past", "stats"] as const;
  const view = eventId === "past" ? "past" : eventId === "stats" ? "stats" : "upcoming";
  const visible = view === "past" ? list.filter((e) => e.ends <= now).reverse() : list.filter((e) => e.ends > now);
  const close = (id?: string) => {
    edit(undefined);
    if (id) void nav(root + "/" + id, { replace: true });
    else if (!event) void nav(root);
  };
  if (data.edit && (eventId === "new" || (editing && editing === eventId && event)))
    return (
      <main className="ev">
        {status}
        <Editor event={event} data={data} disabled={disabled} save={save} close={close} />
      </main>
    );
  const back = <Link to={root}>‹ {t.back}</Link>;
  if (!event && eventId && !tabs.some((k) => k === eventId))
    return (
      <main className="ev">
        {back}
        <p>{t.revoked}</p>
      </main>
    );
  if (!event)
    return (
      <main className="ev">
        {status}
        <div className="ev-bar">
          <nav>
            {tabs.map((k) => (
              <Link key={k} to={root + (k === "upcoming" ? "" : "/" + k)} aria-current={view === k ? "page" : undefined}>
                {t[k]}
              </Link>
            ))}
          </nav>
          {data.edit && (
            <Link className="ev-primary" to={root + "/new"}>
              ＋ {t.create}
            </Link>
          )}
        </div>
        <div className="ev-filter">
          <button aria-pressed={!category} onClick={() => filter("")}>
            {t.every}
          </button>
          {Array.from(categories, ([c, label]) => (
            <button key={c} aria-pressed={category === c} onClick={() => filter(category === c ? "" : c)}>
              {label}
            </button>
          ))}
        </div>
        {view === "stats" ? (
          <Statistics labels={categories} root={root} events={list} now={now} exportable={take && writable && !queue.length} />
        ) : (
          <>
            {!visible.length && <p className="ev-empty">{t.empty}</p>}
            {visible.map((e, i) => {
              const mine = e.people.find((p) => p.member === actor);
              return (
                <section key={e.id}>
                  {(!i || date(visible[i - 1]) !== date(e)) && <h2 className="ev-date">{date(e)}</h2>}
                  <Link className="ev-row" to={root + "/" + e.id}>
                    <span className="ev-clock">{time(e)}</span>
                    <span>
                      <strong>{e.title}</strong>
                      <small>
                        {[categoryLabel(e, t), e.place].filter(Boolean).join(" · ")}
                        {e.resources.length ? " · ♫ " + e.resources.length : ""}
                      </small>
                    </span>
                    <span className="ev-state">
                      {e.cancelled
                        ? t.cancelled
                        : e.starts <= now && e.attendance
                          ? take
                            ? e.completed
                              ? t.done
                              : t.count
                            : t[mine?.mark ?? "unknown"]
                          : mine && e.rsvp
                            ? t[mine.reply ?? "waiting"]
                            : ""}{" "}
                      ›
                    </span>
                  </Link>
                </section>
              );
            })}
          </>
        )}
      </main>
    );
  const e = event;
  const mine = e.people.find((p) => p.member === actor);
  const started = e.starts <= now;
  const change = { id: e.id, revision: e.revision };
  const following = laterRevisions(e, events, now);
  const pending = queue.filter((q) => q.id === e.id);
  const people = e.people.filter((p) => p.name.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <main className="ev">
      {status}
      <div className="ev-bar">
        {back}
        {data.edit && !e.cancelled && !started && (
          <button disabled={disabled} onClick={() => edit(e.id)}>
            {t.edit}
          </button>
        )}
      </div>
      <article>
        <small>
          {categoryLabel(e, t)}
          {e.cancelled ? " · " + t.cancelled : ""}
        </small>
        <h1>{e.title}</h1>
        <b>
          {date(e)} · {time(e)}
        </b>
        {e.place && <p>{e.place}</p>}
        {e.note && <p className="ev-description">{e.note}</p>}
        {e.resources.map((id) => {
          const r = data.resources.find((r) => r.id === id);
          if (!r) return <p key={id}>{t.unavailable}</p>;
          const folder = r.kind === "folder" ? r.id : r.parent;
          const path = r.score
            ? readerHref({ choirId, scoreId: r.score, experience: false })
            : root.replace(/events$/, "materials") + (folder ? "/" + folder : "");
          return (
            <Link key={id} className="ev-resource" state={{ eventMaterial: r.id }} to={path}>
              {r.setlist ? "♫ " : "↗ "}
              {r.name} ›
            </Link>
          );
        })}
      </article>
      {mine && e.rsvp && (
        <section>
          <h2>{t.reply}</h2>
          {!started && !e.cancelled ? (
            <div className="ev-choices">
              {replies.map((reply) => (
                <button
                  key={reply}
                  aria-pressed={mine.reply === reply}
                  disabled={disabled}
                  onClick={() => void save({ ...change, action: "reply", reply })}
                >
                  {t[reply]}
                </button>
              ))}
            </div>
          ) : (
            t[mine.reply ?? "waiting"]
          )}
        </section>
      )}
      {mine && e.attendance && !take && started && !e.cancelled && (
        <p>
          {t.record} · {t[mine.mark ?? "unknown"]}
        </p>
      )}
      {take && (e.attendance || e.rsvp) && (
        <section>
          {e.rsvp && (
            <p className="ev-options">
              {([...replies, "waiting"] as const).map((k) => (
                <span key={k}>
                  {t[k]} <b>{e.people.filter((p) => (p.reply ?? "waiting") === k).length}</b>
                </span>
              ))}
            </p>
          )}
          {started && e.attendance && (
            <div className="ev-bar">
              <h2>
                {t.record} ·{" "}
                {
                  e.people.filter((p) => {
                    const local = pending.find((q) => q.member === p.member);
                    return local ? local.mark : p.mark;
                  }).length
                }
                /{e.people.length}
              </h2>
              {!!e.completed && <span>{t.done}</span>}
            </div>
          )}
          {e.people.length > 6 && (
            <input
              type="search"
              value={search}
              placeholder={t.search}
              aria-label={t.search}
              onChange={(a) => find(a.target.value)}
            />
          )}
          {people.map((p) => {
            const item = pending.find((q) => q.member === p.member);
            return (
              <div className="ev-person" key={p.member}>
                <div className="ev-bar">
                  <strong>{p.name || "—"}</strong>
                  {e.rsvp && <small>{t[p.reply ?? "waiting"]}</small>}
                </div>
                {started && e.attendance && (
                  <div className="ev-choices">
                    {marks.map((m) => (
                      <button
                        key={m}
                        aria-pressed={(item ? item.mark : p.mark) === m}
                        disabled={!!item || !!e.cancelled}
                        onClick={() => void mark(e, p, p.mark === m ? null : m)}
                      >
                        {t[m]}
                      </button>
                    ))}
                  </div>
                )}
                {item && (
                  <small>
                    {t.pending} · {t[item.mark ?? "unknown"]}
                  </small>
                )}
                {item && conflicts.includes(item.op) && (
                  <p role="alert">
                    {t.conflict} · {t[p.mark ?? "unknown"]} <button onClick={() => void forget(item)}>{t.discard}</button>
                  </p>
                )}
              </div>
            );
          })}
          {started && e.attendance && !e.completed && !e.cancelled && (
            <button
              className="ev-primary"
              disabled={disabled || !!pending.length || !e.people.length}
              onClick={() => {
                if (e.people.every((p) => p.mark) || window.confirm(t.missing)) void save({ ...change, action: "complete" });
              }}
            >
              {t.complete}
            </button>
          )}
        </section>
      )}
      {data.edit && !e.cancelled && (
        <footer className="ev-bar">
          <button
            disabled={disabled || !!pending.length}
            onClick={() => {
              if (!window.confirm(t.confirm)) return;
              void save({ ...(cancelBatch ?? change), action: "cancel", future: !!cancelBatch });
              setCancelBatch(undefined);
            }}
          >
            {t.cancel}
          </button>
          {(cancelBatch || following.length > 0) && (
            <label>
              <input type="checkbox" checked={!!cancelBatch} onChange={(a) => setCancelBatch(a.target.checked ? { ...change, following } : undefined)} />
              {t.later}
            </label>
          )}
        </footer>
      )}
    </main>
  );
}
