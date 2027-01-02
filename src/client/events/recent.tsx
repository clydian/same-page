import { CalendarDays, ChevronRight, MapPin } from "lucide-react";
import { Link } from "react-router-dom";
import { useAppLocale } from "../../i18n";
import { useEventAccess } from "./access";
import { eventDate, eventTimes, nearest, useNow } from "./agenda";
import { useLabels } from "./labels";
import { useSchedule } from "./use-schedule";
import "../drive-entry/home.css";

export default function Recent() {
  const access = useEventAccess();
  return access ? <Preview key={JSON.stringify([access.userId, access.choirId])} {...access} /> : null;
}

function Preview({ userId, choirId, writable }: NonNullable<ReturnType<typeof useEventAccess>>) {
  const t = useLabels();
  const { locale } = useAppLocale();
  const now = useNow();
  const { data, recent, issue } = useSchedule(userId, choirId, writable, now);
  if (issue === "revoked" || issue === "login") return null;
  const root = "/choirs/" + encodeURIComponent(choirId) + "/events";
  const cached = data && nearest(data.events, now);
  const event = recent ? recent.event : cached;
  const mine = cached?.people.find((p) => p.member === data?.actor);
  const reply = recent ? recent.event?.reply : mine && cached?.rsvp ? (mine.reply ?? "waiting") : null;
  return (
    <section className="home-agenda home-panel">
      <div className="home-heading">
        <h2>
          <CalendarDays size={19} aria-hidden="true" />
          {t.recent}
        </h2>
        <Link to={root}>
          {t.full}
          <ChevronRight size={17} aria-hidden="true" />
        </Link>
      </div>
      {event ? (
        <Link className="home-event home-row" to={root + "/" + event.id} state={{ fromHome: true }}>
          <strong>{event.title}</strong>
          <span className="home-event-date">
            <span>
              {new Date(event.starts).toDateString() === new Date(now).toDateString() && t.today + " · "}
              {eventDate(event, locale, now)}
            </span>
            <span>{eventTimes(event, locale).join(" – ")}</span>
          </span>
          {event.place && (
            <span className="home-event-meta">
              <MapPin size={16} aria-hidden="true" />
              {event.place}
            </span>
          )}
          <span className="home-event-state">
            {event.ends <= now ? t.ended : event.starts <= now ? t.ongoing : reply ? t[reply] : null}
          </span>
        </Link>
      ) : data || recent ? (
        <p>{t.emptySchedule}</p>
      ) : null}
    </section>
  );
}
