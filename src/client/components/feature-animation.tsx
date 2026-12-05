import { Play, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useMessages } from "../../i18n";

// The existing illustrations play for 4.8 seconds, then return to their cover.
const DURATION_MS = 4_800;

export function FeatureAnimation({ illustration, animation, label }: {
  illustration: string;
  animation: string;
  label: string;
}) {
  const t = useMessages("entry");
  const common = useMessages("common");
  const container = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tried = useRef(false);
  const [requested, setRequested] = useState(false);
  const [source, setSource] = useState<string | null>(null);

  useEffect(() => {
    if (!container.current) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) setRequested(false);
      if (entry.intersectionRatio >= .5 && !motion.matches && !tried.current) setRequested(true);
    }, { threshold: [0, .5] });
    const onMotionChange = () => { if (motion.matches) setRequested(false); };
    observer.observe(container.current);
    motion.addEventListener("change", onMotionChange);
    return () => {
      observer.disconnect();
      motion.removeEventListener("change", onMotionChange);
    };
  }, []);

  useEffect(() => {
    if (!requested) return;
    const controller = new AbortController();
    let url: string | undefined;
    // A fresh object URL restarts cached WebP animations reliably on replay.
    void fetch(animation, { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error("Animation unavailable");
        return response.blob();
      })
      .then(blob => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setSource(url);
      })
      .catch(() => {
        if (!controller.signal.aborted) setRequested(false);
      });
    return () => {
      controller.abort();
      clearTimeout(timer.current);
      if (url) URL.revokeObjectURL(url);
    };
  }, [animation, requested]);

  const image = requested ? source ?? illustration : illustration;
  return (
    <div ref={container} className="home-demo home-demo--illustration">
      <img
        key={image}
        src={image}
        alt=""
        width={768}
        height={512}
        loading="lazy"
        decoding="async"
        onLoad={() => {
          if (!requested || !source) return;
          clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            tried.current = true;
            setRequested(false);
          }, DURATION_MS);
        }}
        onError={() => setRequested(false)}
      />
      <button
        className="home-demo__control"
        type="button"
        aria-label={requested ? t("showcase.stopDemo", { label }) : common("demoPlay", { label })}
        onClick={() => {
          tried.current = true;
          setSource(null);
          setRequested(!requested);
        }}
      >
        {requested ? <Square size={16} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
      </button>
    </div>
  );
}
