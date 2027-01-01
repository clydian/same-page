import { useEffect } from "react";
import { CalendarDays, ChevronRight, Clock3, MapPin } from "lucide-react";
import { Link } from "react-router-dom";
import { useAppLocale } from "../../i18n";
import { useEventAccess } from "./access";
import { eventDate, eventTimes, nearest, useNow } from "./agenda";
import { useLabels } from "./labels";
import { useSchedule } from "./use-schedule";
import "./recent.css";

export default function Recent() {
  const access = useEventAccess();
  return access ? <Preview key={JSON.stringify([access.userId, access.choirId])} {...access} /> : null;
}

function Preview({ userId, choirId, writable }: NonNullable<ReturnType<typeof useEventAccess>>) {
  const t = useLabels();
  const { locale } = useAppLocale();
  const now = useNow();
  const { data, recent, issue, refresh } = useSchedule(userId, choirId, writable, true);
  const expired = recent?.refreshAt != null && now >= recent.refreshAt;
  useEffect(() => {
    if (expired) refresh();
  }, [expired, refresh]);
  if (issue === "revoked" || issue === "login") return null;
  const root = "/choirs/" + encodeURIComponent(choirId) + "/events";
  const cached = data && nearest(data.events, now);
  const event = recent ? recent.event : cached;
  const mine = cached?.people.find((p) => p.member === data?.actor);
  const reply = recent ? recent.event?.reply : mine && cached?.rsvp ? mine.reply ?? "waiting" : null;
  return (
    <section className="home-agenda">
      <div className="home-agenda-heading">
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
        <Link className="home-event" to={root + "/" + event.id} state={{ fromHome: true }}>
          <span className="home-event-date">
            {new Date(event.starts).toDateString() === new Date(now).toDateString() && t.today + " · "}
            {eventDate(event, locale, now)}
          </span>
          <strong>{event.title}</strong>
          <span className="home-event-meta">
            <span>
              <Clock3 size={16} aria-hidden="true" />
              {eventTimes(event, locale).join(" – ")}
            </span>
            {event.place && (
              <span>
                <MapPin size={16} aria-hidden="true" />
                {event.place}
              </span>
            )}
          </span>
          <span className="home-event-state">
            {event.ends <= now
              ? t.ended
              : event.starts <= now
                ? t.ongoing
                : reply
                  ? t[reply]
                  : null}
          </span>
        </Link>
      ) : data || recent ? (
        <p>{t.empty}</p>
      ) : null}
    </section>
  );
}
