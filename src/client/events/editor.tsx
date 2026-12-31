import { useState, type FormEvent } from "react";
import { fromAbsolute, parseDateTime } from "@internationalized/date";
import { presets, type DriveEvent, type Schedule, type Details, type Occurrence } from "../../shared/events";
import { categoryLabel, useLabels } from "./labels";
import { laterRevisions } from "./series";
import { day } from "./report";
function clock(ms: number, zone: string) {
  return fromAbsolute(ms, zone).toString().slice(11, 16);
}
export function Editor({
  event: latest,
  data,
  disabled,
  save,
  close,
}: {
  event?: DriveEvent;
  data: Schedule;
  disabled: boolean;
  save: (body: { action: string; [key: string]: unknown }) => Promise<boolean>;
  close: (id?: string) => void;
}) {
  const t = useLabels();
  // Background reads must never advance an open form's optimistic lock.
  const [event] = useState(latest);
  const zone = event?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const current = event ? laterRevisions(event, data.events) : [];
  const [following] = useState(current);
  const [future, setFuture] = useState(false);
  const stale = latest?.id !== event?.id || latest?.revision !== event?.revision ||
    (future && JSON.stringify(current) !== JSON.stringify(following));
  const [series] = useState(() => crypto.randomUUID());
  const [weekly, repeat] = useState(false),
    [all, setAll] = useState(!event?.invite),
    [error, setError] = useState(false);
  const [start] = useState(() => event?.starts ?? Math.ceil((Date.now() + 60000) / 3600000) * 3600000);
  const end = event?.ends ?? Math.min(start + 3600000, new Date(start).setHours(23, 59));
  const categories = [
    ...new Set([...data.events.map((e) => categoryLabel(e, t)), ...presets.map((key) => t[key])]),
  ];
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (disabled || stale) return;
    const form = new FormData(e.currentTarget);
    const get = (key: string) => String(form.get(key) ?? "").trim();
    const invite = all ? null : form.getAll("people").map(String);
    const category = get("category");
    const unchanged = event && category === categoryLabel(event, t);
    const details: Details = {
      title: get("title"),
      category: unchanged ? event.category : category,
      preset: unchanged ? event.preset : presets.find((key) => t[key] === category),
      place: get("place"),
      note: get("note"),
      rsvp: form.has("rsvp"),
      attendance: form.has("attendance"),
      invite,
      resources: form.getAll("resource").map(String),
      zone,
    };
    const date = get("date");
    const slots: Occurrence[] = [];
    if (event) {
      // Preserve exact instants, including the second occurrence of a repeated wall time.
      const instant = (time: string, original: number) =>
        date === day(original, zone) && time === clock(original, zone)
          ? original
          : parseDateTime(date + "T" + time).toDate(zone).getTime();
      slots.push({ starts: instant(get("start"), start), ends: instant(get("end"), end) });
    } else {
      const a = new Date(date + "T" + get("start")),
        b = new Date(date + "T" + get("end"));
      const until = weekly ? get("until") : date;
      while (day(a.getTime(), zone) <= until && slots.length <= 53) {
        slots.push({ starts: a.getTime(), ends: b.getTime() });
        a.setDate(a.getDate() + 7);
        b.setDate(b.getDate() + 7);
      }
    }
    if (
      !details.title ||
      !details.category ||
      invite?.length === 0 ||
      !slots.length ||
      slots.length > 53 ||
      slots.some((s) => s.starts >= s.ends) ||
      details.resources.length > 40
    ) {
      setError(true);
      return;
    }
    setError(false);
    if (
      await save(
        event
          ? { action: "edit", id: event.id, revision: event.revision, details, slot: slots[0], future, following: future ? following : undefined }
          : { action: "create", series, details, slots },
      )
    )
      close(event?.id ?? series + "-0");
    else if (event && slots[0].starts <= Date.now()) setError(true);
  }
  return (
    <form className="ev-editor" onSubmit={(e) => void submit(e)}>
      <div className="ev-bar">
        <button type="button" onClick={() => close()}>
          ‹ {t.back}
        </button>
        <h1>{event ? t.edit : t.create}</h1>
        <button disabled={disabled || stale} className="ev-primary">
          {t.save}
        </button>
      </div>
      {stale ? (
        <div className="ev-bar" role="alert">
          {t.conflict}
          <button type="button" onClick={() => close()}>{t.discardDraft}</button>
        </div>
      ) : error && <p role="alert">{t.invalid}</p>}
      <div className="ev-fields">
        <label>
          {t.name}
          <input name="title" required maxLength={140} defaultValue={event?.title} />
        </label>
        <label>
          {t.category}
          <input
            name="category"
            list="categories"
            required
            maxLength={48}
            placeholder={t.other}
            defaultValue={event && categoryLabel(event, t)}
          />
        </label>
        <datalist id="categories">
          {categories.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </div>
      <div className="ev-times">
        <label>
          {t.date}
          <input type="date" required name="date" defaultValue={day(start, zone)} />
        </label>
        <label>
          {t.start}
          <input type="time" name="start" required defaultValue={clock(start, zone)} />
        </label>
        <label>
          {t.end}
          <input type="time" name="end" required defaultValue={clock(end, zone)} />
        </label>
      </div>
      {!event && (
        <div className="ev-bar">
          <label>
            <input type="checkbox" checked={weekly} onChange={(e) => repeat(e.target.checked)} />
            {t.weekly}
          </label>
          {weekly && (
            <label>
              {t.until}
              <input type="date" name="until" required />
            </label>
          )}
        </div>
      )}
      <label>
        {t.place}
        <input name="place" maxLength={200} defaultValue={event?.place} />
      </label>
      <label>
        {t.note}
        <textarea name="note" rows={2} maxLength={3000} defaultValue={event?.note} />
      </label>
      <div className="ev-bar">
        <strong>{t.audience}</strong>
        <select aria-label={t.audience} value={all ? "all" : "some"} onChange={(e) => setAll(e.target.value === "all")}>
          <option value="all">{t.all}</option>
          <option value="some">{t.select}</option>
        </select>
      </div>
      {!all && (
        <div className="ev-options">
          {data.members.map((p) => (
            <label key={p.member}>
              <input type="checkbox" name="people" value={p.member} defaultChecked={event?.invite?.includes(p.member)} />
              {p.name}
            </label>
          ))}
        </div>
      )}
      <div className="ev-options">
        <label>
          <input type="checkbox" name="rsvp" defaultChecked={event?.rsvp ?? true} />
          {t.rsvp}
        </label>
        <label>
          <input type="checkbox" name="attendance" defaultChecked={event?.attendance ?? true} />
          {t.take}
        </label>
      </div>
      {data.resources.length > 0 && (
        <details open={!!event?.resources.length}>
          <summary>{t.resources}</summary>
          <div className="ev-options">
            {data.resources.map((r) => (
              <label key={r.id}>
                <input type="checkbox" name="resource" value={r.id} defaultChecked={event?.resources.includes(r.id)} />
                {r.setlist ? "♫ " : r.kind === "folder" ? "▸ " : ""}
                {r.name}
              </label>
            ))}
          </div>
        </details>
      )}
      {following.length > 0 && (
        <label>
          <input type="checkbox" name="future" checked={future} onChange={(e) => setFuture(e.target.checked)} />
          {t.later}
        </label>
      )}
    </form>
  );
}
