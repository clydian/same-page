import { useEffect, useRef, useState } from "react";
import { useMessages } from "../../i18n";
import type { ProductIntro } from "../../shared/public-intro";
import { FeatureAnimation } from "../components/feature-animation";
import degrees from "../assets/home/degrees.webp";
import degreesAnimation from "../assets/home/degrees-animation.webp";
import loop from "../assets/home/loop.webp";
import loopAnimation from "../assets/home/loop-animation.webp";

type Card = ProductIntro["player"] & { tab: string };
type Section = "notes" | "player" | "practice";
function Deck({
  id,
  items,
  active,
  activate,
}: {
  id: Section;
  items: Card[];
  active: boolean;
  activate: (id: string) => void;
}) {
  const intro = useMessages("public-intro");
  const rail = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [started, start] = useState(-1);
  const [run, restart] = useState(0);
  const [reduced, reduce] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => reduce(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const stop = () => {
    setPaused(true);
    start(-1);
  };
  const go = (i: number) => {
    if (!items[i] || !rail.current) return;
    activate("feature-" + id);
    setPaused(false);
    start(-1);
    if (i === index) restart((n) => n + 1);
    rail.current.scrollTo({ left: i * rail.current.clientWidth, behavior: "instant" });
  };
  const playing = active && !paused && !reduced && started === index;
  // A newly visible slide must wait for its own WebP to load before counting down.
  if ((!active || reduced) && started !== -1) start(-1);
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => {
      if (index === items.length - 1) stop();
      else rail.current?.scrollTo({ left: (index + 1) * rail.current.clientWidth });
    }, 7200);
    return () => clearTimeout(timer);
  }, [playing, index, items.length]);
  return (
    <section
      className="deck"
      id={"feature-" + id}
      aria-labelledby={id + "-heading"}
      onFocus={(e) => {
        if (e.target.matches(":focus-visible")) stop();
      }}
      onKeyDown={(e) => {
        if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
          e.preventDefault();
          const next = index + (e.key === "ArrowLeft" ? -1 : 1);
          if (items[next]) {
            if (e.target instanceof Element && e.target.closest(".choices"))
              e.currentTarget.querySelectorAll<HTMLButtonElement>(".choices button")[next]?.focus();
            go(next);
          }
        }
      }}
    >
      <div className="deckhead">
        <h2 id={id + "-heading"}>{intro(`home.${id}`)}</h2>
      </div>
      <div className="choices" role="group" aria-labelledby={id + "-heading"}>
        {items.map((item, i) => (
          <button key={item.id} aria-pressed={index === i} onClick={() => go(i)}>
            {item.tab}
            {index === i && playing && <i aria-hidden="true" />}
          </button>
        ))}
      </div>
      <div
        className="slides"
        ref={rail}
        tabIndex={0}
        aria-labelledby={id + "-heading"}
        onClickCapture={stop}
        onTouchStart={() => activate("feature-" + id)}
        onWheel={(e) => {
          if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) activate("feature-" + id);
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          const next = Math.max(0, Math.min(items.length - 1, Math.round(el.scrollLeft / el.clientWidth)));
          if (next !== index) {
            start(-1);
            setPaused(false);
            setIndex(next);
          }
        }}
      >
        {items.map((item, i) => {
          const { title: name, description: desc } = item;
          return (
            <article
              key={item.id}
              data-note-feature={id === "notes" ? item.id : undefined}
              inert={i !== index}
              aria-hidden={i !== index}
            >
              <FeatureAnimation
                key={String(active && index === i) + "-" + run + "-" + reduced}
                inlineControl
                onStart={() => {
                  if (active && index === i && !paused) start(i);
                }}
                {...item}
                label={name}
                alt={item.alt || name}
                autoplay={active && i === index}
              />
              <div className="explain">
                <h3>{name}</h3>
                <p>{desc}</p>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
export function HomeFeatures({ content }: { content: ProductIntro }) {
  const t = useMessages("public-intro");
  const tab = (item: ProductIntro["player"]) => ({ ...item, tab: t("home.tabs." + item.id) });
  const example = (item: ProductIntro["player"]) =>
    tab({
      ...item,
      title: t("home.examples." + item.id + ".title"),
      description: t("home.examples." + item.id + ".description"),
    });
  const groups = {
    notes: content.notes.items.map(example),
    player: [
      tab({ ...content.player, title: t("home.tabs.player"), description: t("home.volume") }),
      tab({
        id: "degrees",
        title: t("home.tabs.degrees"),
        description: t("home.degrees"),
        illustration: degrees,
        animation: degreesAnimation,
        alt: "",
      }),
      tab({
        id: "loop",
        title: t("home.tabs.loop"),
        description: t("home.loop"),
        illustration: loop,
        animation: loopAnimation,
        alt: "",
      }),
    ],
    practice: content.practice.items.map(example),
  };
  const root = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState("");
  useEffect(() => {
    if (!root.current) return;
    const all = Array.from(root.current.querySelectorAll<HTMLElement>(".slides"));
    const update = () => {
      let best = Infinity,
        key = "";
      for (const section of all) {
        const r = section.getBoundingClientRect();
        const distance = Math.abs((r.top + r.bottom - innerHeight) / 2);
        if (
          distance < best &&
          Math.min(innerHeight, r.bottom) - Math.max(0, r.top) >= 0.53 * Math.min(innerHeight, r.height)
        ) {
          best = distance;
          key = section.closest("section")?.id ?? "";
        }
      }
      setCurrent(document.hidden ? "" : key);
    };
    update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, []);
  return (
    <div ref={root} id="features">
      {(["notes", "player", "practice"] as const).map((id) => (
        <Deck key={id} id={id} items={groups[id]} activate={setCurrent} active={current === "feature-" + id} />
      ))}
    </div>
  );
}
