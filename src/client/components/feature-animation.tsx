import { Play, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useMessages } from "../../i18n";

// The existing illustrations play for 4.8 seconds, then return to their cover.
const DURATION_MS = 4_800;

export function FeatureAnimation({ illustration, animation, label, inlineControl = false, onStart, alt = "", eager = false, autoplay = true }: {
  illustration: string;
  animation: string;
  label: string;
  inlineControl?: boolean;
  onStart?: () => void;
  alt?: string;
  eager?: boolean;
  autoplay?: boolean;
}) {
  const t = useMessages("entry");
  const common = useMessages("common");
  const container = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tried = useRef(false);
  const [playback, setPlayback] = useState<{ url?: string } | null>(null);
  const requested = playback !== null;
  const source = playback?.url;

  useEffect(() => {
    if (!container.current) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) setPlayback(null);
      if (autoplay && entry.intersectionRatio >= .5 && !motion.matches && !tried.current) {
        setPlayback(current => current ?? {});
      }
    }, { threshold: [0, .5] });
    const onMotionChange = () => { if (motion.matches) setPlayback(null); };
    observer.observe(container.current);
    motion.addEventListener("change", onMotionChange);
    return () => {
      observer.disconnect();
      motion.removeEventListener("change", onMotionChange);
    };
  }, [autoplay]);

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
        setPlayback({ url });
      })
      .catch(() => {
        if (!controller.signal.aborted) setPlayback(null);
      });
    return () => {
      controller.abort();
      clearTimeout(timer.current);
      if (url) URL.revokeObjectURL(url);
    };
  }, [animation, requested]);

  const [failedIllustration, setFailedIllustration] = useState<string>();
  const image = source ?? illustration;
  return (
    <div ref={container} className="home-demo home-demo--illustration" data-update-busy={requested ? "true" : undefined} style={{ visibility: !source && failedIllustration === illustration ? "hidden" : undefined }}>
      <img
        key={image}
        src={image}
        alt={alt}
        width={768}
        height={512}
        loading={source || eager ? "eager" : "lazy"}
        fetchPriority={eager && !source ? "high" : undefined}
        decoding="async"
        onLoad={() => {
          if (!requested || !source) return;
          onStart?.();
          clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            tried.current = true;
            setPlayback(null);
          }, DURATION_MS);
        }}
        onError={() => {
          if (!source) setFailedIllustration(illustration);
          setPlayback(null);
        }}
      />
      <button
        className="home-demo__control"
        type="button"
        aria-label={requested ? t("showcase.stopDemo", { label }) : common("demoPlay", { label })}
        onClick={() => {
          tried.current = true;
          setPlayback(current => current ? null : {});
        }}
      >
        {!inlineControl && (requested ? <Square size={16} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />)}
      </button>
    </div>
  );
}
