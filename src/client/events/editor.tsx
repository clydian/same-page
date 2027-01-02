import {
  ArrowLeft,
  CalendarDays,
  Check,
  ChevronDown,
  FileText,
  Folder,
  ListMusic,
  MapPin,
  Paperclip,
  Repeat2,
  Tag,
  Users,
} from "lucide-react";
import { flushSync } from "react-dom";
import { useExitLayer } from "../navigation/navigation-context";
import { useUnsavedChangesGuard } from "../settings/use-unsaved-changes";
import { useState, type FormEvent } from "react";
import { fromAbsolute, parseDateTime } from "@internationalized/date";
import { presets, type DriveEvent, type Schedule, type Details, type Occurrence } from "../../shared/events";
import { categoryLabel, useLabels } from "./labels";
import { useAppLocale } from "../../i18n";
import { deviceZone } from "./agenda";
import { laterRevisions } from "./series";
import { day } from "./report";
function clock(ms: number, zone: string) {
  return fromAbsolute(ms, zone).toString().slice(11, 16);
}
export function Editor({
  event: latest,
  initialDate,
  data,
  disabled,
  saving,
  save,
  close,
}: {
  event?: DriveEvent;
  initialDate?: string;
  data: Schedule;
  disabled: boolean;
  saving?: boolean;
  save: (body: { action: string; [key: string]: unknown }) => Promise<boolean>;
  close: (id?: string) => void;
}) {
  const t = useLabels();
  const { locale } = useAppLocale();
  // Background reads must never advance an open form's optimistic lock.
  const [event] = useState(latest);
  const [dirty, setDirty] = useState(false);
  const { confirmation, confirm } = useUnsavedChangesGuard({
    dirty,
    discard: event ? () => close() : () => flushSync(() => setDirty(false)),
    saveState: { blocked: disabled, pending: saving, message: null },
  });
  function back() {
    if (event && dirty) return confirm();
    close();
    return true;
  }
  // Existing events edit in place. New events leave via the guarded route.
  useExitLayer(!!event, "editing", destination => destination || back());
  const localZone = deviceZone();
  const zone = event?.zone ?? localZone;
  const current = event ? laterRevisions(event, data.events) : [];
  const [following] = useState(current);
  const [future, setFuture] = useState(false);
  const stale =
    latest?.id !== event?.id ||
    latest?.revision !== event?.revision ||
    (future && JSON.stringify(current) !== JSON.stringify(following));
  const [series] = useState(() => crypto.randomUUID());
  const [weekly, repeat] = useState(false),
    [all, setAll] = useState(!event?.invite),
    [error, setError] = useState(false);
  const [start] = useState(() => event?.starts ?? Math.ceil((Date.now() + 60000) / 3600000) * 3600000);
  const end = event?.ends ?? Math.min(start + 3600000, new Date(start).setHours(23, 59));
  const categories = [...new Set([...data.events.map((e) => categoryLabel(e, t)).filter(Boolean), ...presets.map((key) => t[key])])];
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (disabled || stale) return;
    const element = e.currentTarget;
    const form = new FormData(element);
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
          : parseDateTime(date + "T" + time)
              .toDate(zone)
              .getTime();
      slots.push({
        starts: instant(get("start"), start),
        ends: instant(get("end"), end),
      });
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
          ? {
              action: "edit",
              id: event.id,
              revision: event.revision,
              details,
              slot: slots[0],
              future,
              following: future ? following : undefined,
            }
          : { action: "create", series, details, slots },
      )
    ) {
      // Back remains available while saving. A late receipt must not navigate away again.
      if (element.isConnected) {
        if (!event) flushSync(() => setDirty(false));
        close(event?.id ?? series + "-0");
      }
    } else if (event && slots[0].starts <= Date.now()) setError(true);
  }
  return (
    <form className="ev-editor" onChange={() => setDirty(true)} onSubmit={(e) => void submit(e)}>
      {confirmation}
      <header className="task-header">
        <button className="icon-button" type="button" aria-label={t.back} onClick={() => void back()}>
          <ArrowLeft size={22} aria-hidden="true" />
        </button>
        <div className="task-header-heading">
          <h1>{event ? t.edit : t.create}</h1>
        </div>
        <button disabled={disabled || stale} className="primary-button">
          <Check size={17} aria-hidden="true" />
          {t.save}
        </button>
      </header>
      {stale ? (
        <div className="ev-bar" role="alert">
          {t.conflict}
          <button type="button" onClick={() => close()}>
            {t.discardDraft}
          </button>
        </div>
      ) : (
        error && <p role="alert">{t.invalid}</p>
      )}
      <fieldset className="ev-group" disabled={saving}>
        <input
          className="ev-name"
          name="title"
          aria-label={t.name}
          placeholder={t.name}
          required
          maxLength={140}
          defaultValue={event?.title}
        />
        <label className="ev-field">
          <Tag aria-hidden="true" />
          <span>{t.category}</span>
          <input
            name="category"
            list="categories"
            maxLength={48}
            placeholder={t.uncategorized}
            defaultValue={event && categoryLabel(event, t)}
          />
        </label>
        <datalist id="categories">
          {categories.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        <label className="ev-field">
          <CalendarDays aria-hidden="true" />
          <span>{t.date}</span>
          <input type="date" required name="date" defaultValue={(!event && initialDate) || day(start, zone)} />
        </label>
        {zone !== localZone && (
          <small>
            {new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: "longGeneric" })
              .formatToParts(start)
              .find((part) => part.type === "timeZoneName")?.value ?? zone}
          </small>
        )}
        <div className="ev-times">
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
          <>
            <label className="ev-field">
              <Repeat2 aria-hidden="true" />
              <span>{t.weekly}</span>
              <input type="checkbox" checked={weekly} onChange={(e) => repeat(e.target.checked)} />
            </label>
            {weekly && (
              <label className="ev-field">
                <CalendarDays aria-hidden="true" />
                <span>{t.until}</span>
                <input type="date" name="until" required />
              </label>
            )}
          </>
        )}
      </fieldset>
      <fieldset className="ev-group" disabled={saving}>
        <label className="ev-field">
          <MapPin aria-hidden="true" />
          <span>{t.place}</span>
          <input name="place" maxLength={200} defaultValue={event?.place} />
        </label>
        <label className="ev-field">
          <FileText aria-hidden="true" />
          <span>{t.note}</span>
          <textarea name="note" rows={2} maxLength={3000} defaultValue={event?.note} />
        </label>
        {data.resources.length > 0 && (
          <details open={!!event?.resources.length}>
            <summary className="ev-field">
              <Paperclip aria-hidden="true" />
              <span>{t.resources}</span>
              <ChevronDown aria-hidden="true" />
            </summary>
            <div className="ev-options">
              {data.resources.map((r) => {
                const Icon = r.setlist ? ListMusic : r.kind === "folder" ? Folder : FileText;
                return (
                  <label key={r.id}>
                    <input
                      type="checkbox"
                      name="resource"
                      value={r.id}
                      defaultChecked={event?.resources.includes(r.id)}
                    />
                    <Icon size={17} aria-hidden="true" />
                    {r.name}
                  </label>
                );
              })}
            </div>
          </details>
        )}
      </fieldset>
      <fieldset className="ev-group" disabled={saving}>
        <label className="ev-field">
          <Users aria-hidden="true" />
          <span>{t.audience}</span>
          <select value={all ? "all" : "some"} onChange={(e) => setAll(e.target.value === "all")}>
            <option value="all">{t.all}</option>
            <option value="some">{t.select}</option>
          </select>
        </label>
        {!all && (
          <div className="ev-options">
            {data.members.map((p) => (
              <label key={p.member}>
                <input
                  type="checkbox"
                  name="people"
                  value={p.member}
                  defaultChecked={event?.invite?.includes(p.member)}
                />
                {p.name}
              </label>
            ))}
          </div>
        )}
        <div className="ev-options">
          <label>
            <input type="checkbox" name="rsvp" defaultChecked={event?.rsvp ?? false} />
            {t.rsvp}
          </label>
          <label>
            <input type="checkbox" name="attendance" defaultChecked={event?.attendance ?? false} />
            {t.take}
          </label>
        </div>
      </fieldset>
      {following.length > 0 && (
        <label className="ev-group ev-field">
          <Repeat2 aria-hidden="true" />
          <span>{t.later}</span>
          <input type="checkbox" name="future" disabled={saving} checked={future} onChange={(e) => setFuture(e.target.checked)} />
        </label>
      )}
    </form>
  );
}
