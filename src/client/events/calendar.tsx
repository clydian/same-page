import { endOfMonth, endOfWeek, startOfMonth, startOfWeek, type CalendarDate } from "@internationalized/date";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useAppLocale } from "../../i18n";
import { useLabels } from "./labels";

export function Calendar({
  mode,
  date,
  today,
  focused,
  counts,
  select,
}: {
  mode: "month" | "week";
  date: CalendarDate;
  today: CalendarDate;
  focused: boolean;
  counts: Map<string, number>;
  select: (date: CalendarDate, focused?: boolean) => void;
}) {
  const { locale } = useAppLocale();
  const t = useLabels();
  const month = mode === "month";
  const first = startOfWeek(month ? startOfMonth(date) : date, locale);
  const last = endOfWeek(month ? endOfMonth(date) : date, locale);
  const days = Array.from({ length: last.compare(first) + 1 }, (_, days) => first.add({ days }));
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { timeZone: "UTC", ...options });
  const weekday = format({
    weekday: locale.startsWith("zh") ? "narrow" : "short",
  });
  const full = format({ dateStyle: "full" });
  const title = month
    ? format({ year: "numeric", month: "long" }).format(date.toDate("UTC"))
    : format({ month: "short", day: "numeric", year: "numeric" }).formatRange(first.toDate("UTC"), last.toDate("UTC"));
  const step = (n: number) => select(date.add(month ? { months: n } : { weeks: n }));
  return (
    <section className="ev-calendar">
      <div className="ev-period">
        <h2 aria-live="polite">{title}</h2>
        <button type="button" aria-label={month ? t.prevMonth : t.prevWeek} onClick={() => step(-1)}>
          <ChevronLeft size={19} />
        </button>
        <button type="button" onClick={() => select(today)}>
          {t.today}
        </button>
        <button type="button" aria-label={month ? t.nextMonth : t.nextWeek} onClick={() => step(1)}>
          <ChevronRight size={19} />
        </button>
      </div>
      <div className="ev-grid">
        {days.slice(0, 7).map((d) => (
          <span key={d.day} aria-hidden="true">
            {weekday.format(d.toDate("UTC"))}
          </span>
        ))}
        {days.map((d) => {
          const key = d.toString();
          const count = counts.get(key) ?? 0;
          const selected = !date.compare(d) && (month || focused);
          return (
            <button
              key={key}
              type="button"
              data-date={key}
              data-outside={(month && d.month !== date.month) || undefined}
              aria-current={!today.compare(d) ? "date" : undefined}
              aria-pressed={selected}
              aria-label={full.format(d.toDate("UTC")) + (count ? " · " + t.title + " " + count : "")}
              onClick={() => select(d, !month && !selected)}
            >
              <span>{d.day}</span>
              <span className="ev-dots">
                {Array.from({ length: Math.min(3, count) }, (_, i) => (
                  <i key={i} />
                ))}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
