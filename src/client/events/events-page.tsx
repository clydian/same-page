import {
  CalendarDays,
  CalendarRange,
  List,
  ChartNoAxesColumn,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  ClipboardCheck,
  Clock3,
  History,
  ListFilter,
  ListMusic,
  MapPin,
  Paperclip,
  Pencil,
  CalendarX,
  Users,
  X,
} from "lucide-react";
import { useAppLocale } from "../../i18n";
import { FloatingAddButton } from "../components/floating-add-button";
import { LibraryTaskDialog } from "../score-library/library-task-dialog";
import { TaskHeader } from "../components/task-header";
import { useAppNavigation } from "../navigation/navigation-context";
import { useEventAccess } from "./access";
import { deviceZone, eventDate, eventTimes, useNow } from "./agenda";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { marks, replies, type DriveEvent } from "../../shared/events";
import { useSchedule } from "./use-schedule";
import { Editor } from "./editor";
import { Statistics } from "./statistics";
import { laterRevisions } from "./series";
import { attended, categoryKey, day } from "./report";
import { categoryLabel, useLabels } from "./labels";
import { readerHref } from "../reader/reader-entry";
import { fromAbsolute, startOfWeek, today } from "@internationalized/date";
import { Calendar } from "./calendar";
import "./events.css";

const tabIcons = {
  upcoming: List,
  month: CalendarDays,
  week: CalendarRange,
  past: History,
  stats: ChartNoAxesColumn,
};
const replyIcons = { yes: Check, no: X, maybe: CircleHelp };

export default function SchedulePage() {
  const access = useEventAccess();
  const t = useLabels();
  const { choirId } = useParams();
  return (
    <div className="app-page ev-page">
      {access ? (
        <Events key={JSON.stringify([access.userId, access.choirId])} {...access} />
      ) : (
        <main className="ev">
          <TaskHeader title={t.title} backTo={"/choirs/" + encodeURIComponent(choirId ?? "") + "/drives"} />
          <p className="ev-empty">{access === null ? t.revoked : "…"}</p>
        </main>
      )}
    </div>
  );
}

function Events({ userId, choirId, eventId, writable, online, recoverAccess }: NonNullable<ReturnType<typeof useEventAccess>>) {
  const { locale } = useAppLocale();
  const navigation = useAppNavigation();
  const { state: origin } = useLocation();
  const t = useLabels(),
    nav = useNavigate();
  const root = "/choirs/" + encodeURIComponent(choirId) + "/events";
  const { data, snapshot, recent, queue, issue, refresh, busy, mark, save, forget, conflicts, unconfirmed, setUnconfirmed, created } =
    useSchedule(userId, choirId, writable);
  const [category, filter] = useState(""),
    [search, find] = useState(""),
    [cancellation, setCancellation] = useState<{
      id: string;
      revision: number;
      future: boolean;
      following: ReturnType<typeof laterRevisions>;
    }>();
  const [editing, edit] = useState<string>();
  const now = useNow();
  const zone = deviceZone();
  const localToday = today(zone);
  const [selected, select] = useState<typeof localToday>();
  const [focused, focusDay] = useState(false);
  const dateCursor = selected ?? localToday;
  const tabs = ["upcoming", "month", "week", "past", "stats"] as const;
  const view = tabs.find((k) => k === eventId) ?? "upcoming";
  const calendar = view === "month" || view === "week";
  const byDay = useMemo(() => {
    const byDay = new Map<string, DriveEvent[]>();
    if (calendar) {
      for (const event of data?.events ?? []) {
        if (category && categoryKey(event) !== category) continue;
        const key = day(event.starts, zone);
        const group = byDay.get(key);
        if (group) group.push(event);
        else byDay.set(key, [event]);
      }
    }
    return byDay;
  }, [calendar, category, data?.events, zone]);
  const home = "/choirs/" + encodeURIComponent(choirId) + "/drives";
  const date = (e: DriveEvent) => eventDate(e, locale, now);
  const [previous, setPrevious] = useState(eventId);
  if (previous !== eventId) {
    setPrevious(eventId);
    setUnconfirmed(false);
    find("");
    setCancellation(undefined);
    edit(undefined);
  }
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [eventId]);
  const disabled = busy || !writable;
  const form = eventId === "new" || !!editing;
  const blocked = !writable && (form || !data || issue === "failed") && issue !== "login" && issue !== "revoked";
  const retry = () => {
    if (writable) refresh();
    else void recoverAccess().catch(() => {});
  };
  const status = (
    <>
      {busy && form ? (
        <p role="status">{t.saving}</p>
      ) : blocked ? (
        <p role="alert">
          {online ? t.reconnect : t.offline} {online && <button onClick={retry}>{t.retry}</button>}
        </p>
      ) : unconfirmed && form ? (
        <p role="alert">{t.unconfirmed}</p>
      ) : issue ? (
        <p role="alert">
          {t[issue]} <button onClick={retry}>{t.retry}</button>
        </p>
      ) : null}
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
  const facts = (e: Pick<DriveEvent, "title" | "starts" | "ends" | "place">, originalZone?: string) => (
    <>
      <h2>{e.title}</h2>
      <p className="ev-info">
        <Clock3 aria-hidden="true" />
        <span>{eventDate(e, locale, now)}</span>
        <span>{eventTimes(e, locale).join(" – ")}</span>
      </p>
      {originalZone && (
        <div className="ev-meta">
          {eventDate(e, locale, now, originalZone)} · {eventTimes(e, locale, originalZone).join(" – ")}
        </div>
      )}
      {e.place && (
        <p className="ev-info">
          <MapPin aria-hidden="true" />
          {e.place}
        </p>
      )}
    </>
  );
  if (!data || !snapshot) {
    const card = recent?.event;
    return (
      <main className="ev">
        <TaskHeader title={t.title} backTo={home} backBehavior="parent" />
        {status}
        {card && card.id === eventId ? <article>{facts(card)}</article> : !issue && writable && "…"}
      </main>
    );
  }
  const { events, actor, take } = data;
  const event = events.find((e) => e.id === eventId);
  const resources = new Set(data.resources.map((r) => r.id));
  const categories = new Map(events.map((e) => [categoryKey(e), categoryLabel(e, t) || t.uncategorized]));
  if (category && !categories.has(category)) filter("");
  const list = (view === "stats" ? snapshot.events : events).filter((e) => !category || categoryKey(e) === category);
  const start = startOfWeek(dateCursor, locale);
  const week = view === "week" && !focused;
  const visible = calendar
    ? Array.from({ length: week ? 7 : 1 }, (_, days) => (week ? start.add({ days }) : dateCursor).toString())
        .flatMap((key) => byDay.get(key) ?? [])
    : view === "past"
      ? list.filter((e) => e.ends <= now).reverse()
      : list.filter((e) => e.ends > now);
  const close = (id?: string) => {
    edit(undefined);
    setUnconfirmed(false);
    if (!event && id) void nav(root + "/" + id, { replace: true });
    else if (!event) navigation.back(root);
  };
  if (data.edit && (eventId === "new" || (editing && editing === eventId && event)))
    return (
      <main className="ev">
        {status}
        <Editor
          initialDate={origin?.calendarDate}
          event={event}
          data={data}
          disabled={disabled}
          saving={busy}
          save={save}
          close={close}
        />
      </main>
    );
  const backTo = origin?.fromHome ? home : root;
  if (!event && eventId && !tabs.some((k) => k === eventId))
    return (
      <main className="ev">
        <TaskHeader title={t.title} backTo={backTo} />
        {created === eventId ? (
          <>
            {status}
            <p role="status">{t.saved}</p>
          </>
        ) : <p>{t.revoked}</p>}
      </main>
    );
  if (!event)
    return (
      <main className="ev ev-overview" data-month={view === "month" || undefined}>
        <TaskHeader title={t.title} backTo={home} backBehavior="parent" />
        <div className="ev-views">
          <nav aria-label={t.title}>
            {tabs.map((k) => {
              const Icon = tabIcons[k];
              return (
                <Link
                  key={k}
                  onClick={() => {
                    if (view !== k) focusDay(false);
                  }}
                  replace
                  to={root + (k === "upcoming" ? "" : "/" + k)}
                  aria-current={view === k ? "page" : undefined}
                >
                  <Icon size={17} aria-hidden="true" />
                  {t[k]}
                </Link>
              );
            })}
          </nav>
          {categories.size > 0 && (
            <label className="ev-filter">
              <ListFilter size={17} aria-hidden="true" />
              <select aria-label={t.category} value={category} onChange={(e) => filter(e.target.value)}>
                <option value="">{t.every}</option>
                {Array.from(categories, ([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} aria-hidden="true" />
            </label>
          )}
        </div>
        {status}
        {calendar && (
          <Calendar
            mode={view}
            date={dateCursor}
            today={localToday}
            byDay={byDay}
            root={root}
            focused={focused}
            select={(d, focus = false) => {
              select(d);
              focusDay(focus);
            }}
          />
        )}
        {view === "stats" ? (
          <Statistics
            labels={categories}
            root={root}
            events={list}
            now={now}
            exportable={take && writable && !queue.length}
          />
        ) : (
          <>
            {!visible.length && <p className="ev-empty">{t.empty}</p>}
            {visible.map((e, i) => {
              const mine = e.people.find((p) => p.member === actor);
              const today = day(e.starts, zone) === localToday.toString();
              const label = categoryLabel(e, t);
              const count = e.resources.filter((id) => resources.has(id)).length;
              let state = "";
              if (e.cancelled) state = t.cancelled;
              else if (e.starts > now) state = mine && e.rsvp ? t[mine.reply ?? "waiting"] : "";
              else if (e.attendance) state = take ? (e.completed ? t.done : t.count) : t[mine?.mark ?? "unknown"];
              else if (e.ends > now) state = t.ongoing;
              return (
                <section key={e.id}>
                  {(!i || date(visible[i - 1]) !== date(e)) && (
                    <h2 className="ev-date">
                      {today && <span>{t.today}</span>}
                      {date(e)}
                    </h2>
                  )}
                  <Link className="ev-row" data-cancelled={!!e.cancelled || undefined} to={root + "/" + e.id}>
                    <span className="ev-clock">
                      {eventTimes(e, locale).map((time, index) => (
                        <time key={index}>{time}</time>
                      ))}
                    </span>
                    <span className="ev-item">
                      <strong>
                        {e.title}
                        {!!count && (
                          <span className="ev-count">
                            <span className="visually-hidden">{t.resources}</span>
                            <Paperclip size={14} aria-hidden="true" />
                            {count}
                          </span>
                        )}
                      </strong>
                      {(label || e.place) && (
                        <span className="ev-meta">
                          {label && <span>{label}</span>}
                          {e.place && (
                            <span>
                              <MapPin size={15} aria-hidden="true" />
                              {e.place}
                            </span>
                          )}
                        </span>
                      )}
                    </span>
                    {state && (
                      <span
                        className="ev-state"
                        data-active={(!e.cancelled && (state === t.yes || state === t.ongoing)) || undefined}
                      >
                        {state}
                      </span>
                    )}
                  </Link>
                </section>
              );
            })}
          </>
        )}
        {data.edit && (
          <FloatingAddButton
            label={t.create}
            onPress={() => void nav(root + "/new", { state: calendar ? { calendarDate: dateCursor.toString() } : undefined })}
          />
        )}
      </main>
    );
  const e = event;
  const mine = e.people.find((p) => p.member === actor);
  const started = e.starts <= now;
  const showOriginalTime = e.zone !== zone && [e.starts, e.ends].some(
    (ms) => fromAbsolute(ms, e.zone).offset !== fromAbsolute(ms, zone).offset,
  );
  const change = { id: e.id, revision: e.revision };
  const following = laterRevisions(e, events, now);
  const pending = queue.filter((q) => q.id === e.id && q.actor === actor);
  const pendingByMember = new Map(pending.map((q) => [q.member, q]));
  const people = e.people.filter((p) => p.name.toLowerCase().includes(search.trim().toLowerCase()));
  const summary = [categoryLabel(e, t), e.cancelled ? t.cancelled : started ? (e.ends <= now ? t.ended : t.ongoing) : ""]
    .filter(Boolean)
    .join(" · ");
  return (
    <main className="ev">
      <TaskHeader
        title={t.detail}
        backTo={backTo}
        actions={
          data.edit && !e.cancelled && (
            <>
              {!started && (
                <button className="icon-button" aria-label={t.edit} title={t.edit} disabled={disabled} onClick={() => edit(e.id)}>
                  <Pencil size={20} aria-hidden="true" />
                </button>
              )}
              <button
                className="icon-button"
                aria-label={t.cancel}
                title={t.cancel}
                disabled={disabled || !!pending.length}
                onClick={() => setCancellation({ ...change, following, future: false })}
              >
                <CalendarX size={21} aria-hidden="true" />
              </button>
            </>
          )
        }
      />
      {status}
      <article>
        {summary && <small>{summary}</small>}
        {facts(e, showOriginalTime ? e.zone : undefined)}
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
              {r.setlist ? <ListMusic aria-hidden="true" /> : <Paperclip aria-hidden="true" />}
              {r.name}
              <ChevronRight aria-hidden="true" />
            </Link>
          );
        })}
      </article>
      {mine && e.rsvp && !(take && started) && (
        <section className="ev-reply">
          <h2>{t.reply}</h2>
          {!started && !e.cancelled ? (
            <div className="ev-choices">
              {replies.map((reply) => {
                const Icon = replyIcons[reply];
                return (
                  <button
                    key={reply}
                    aria-pressed={mine.reply === reply}
                    disabled={disabled}
                    onClick={() => void save({ ...change, action: "reply", reply })}
                  >
                    <Icon size={17} aria-hidden="true" />
                    {t[reply]}
                  </button>
                );
              })}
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
        <section className="ev-roll">
          {e.rsvp && (
            <p className="ev-options">
              <Users size={17} aria-hidden="true" />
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
                <ClipboardCheck size={19} aria-hidden="true" />
                {t.record} ·{" "}
                {
                  e.people.filter((p) => {
                    const local = pendingByMember.get(p.member);
                    return attended(local ? local.mark : p.mark);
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
            const item = pendingByMember.get(p.member);
            const selectedMark = item ? item.mark : p.mark;
            return (
              <div className="ev-person" key={p.member}>
                <div className="ev-bar">
                  <strong>{p.name || "—"}</strong>
                  {e.rsvp && <small>{t[p.reply ?? "waiting"]}</small>}
                </div>
                {started && e.attendance && (
                  <div className="ev-choices" role="group" aria-label={p.name}>
                    {marks.map((m) => (
                      <button
                        key={m}
                        aria-pressed={selectedMark === m}
                        disabled={!!e.cancelled || (!!item && (online || conflicts.includes(item.op)))}
                        onClick={() => void mark(e, p, selectedMark === m ? null : m)}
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
                    {t.conflict} · {t[p.mark ?? "unknown"]}{" "}
                    <button onClick={() => void forget(item)}>{t.discard}</button>
                  </p>
                )}
              </div>
            );
          })}
          {started && e.attendance && !e.completed && !e.cancelled && (
            <button
              className="primary-button"
              disabled={disabled || !!pending.length || !e.people.length}
              onClick={() => {
                if (e.people.every((p) => p.mark) || window.confirm(t.missing))
                  void save({ ...change, action: "complete" });
              }}
            >
              {t.complete}
            </button>
          )}
        </section>
      )}
      {cancellation && data.edit && !e.cancelled && (
        <LibraryTaskDialog title={t.confirm} size="compact" onClose={() => setCancellation(undefined)}>
          <p>{e.title} · {date(e)}</p>
          {cancellation.following.length > 0 && (
            <label className="ev-cancel-scope">
              <input
                type="checkbox"
                checked={cancellation.future}
                onChange={(a) => setCancellation({ ...cancellation, future: a.target.checked })}
              />
              {t.later}
            </label>
          )}
          <div className="dialog-actions">
            <button className="secondary-button" onClick={() => setCancellation(undefined)}>{t.back}</button>
            <button
              className="primary-button destructive-button"
              disabled={disabled || !!pending.length}
              onClick={() => {
                void save({ ...cancellation, action: "cancel", following: cancellation.future ? cancellation.following : undefined });
                setCancellation(undefined);
              }}
            >
              {t.cancel}
            </button>
          </div>
        </LibraryTaskDialog>
      )}
    </main>
  );
}
