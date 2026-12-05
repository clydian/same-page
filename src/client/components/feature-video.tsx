import { Pause, Play } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useMessages } from "../../i18n";

export function FeatureVideo({ illustration, video, label }: {
  illustration: string;
  video: string;
  label: string;
}) {
  const t = useMessages("entry");
  const common = useMessages("common");
  const player = useRef<HTMLVideoElement>(null);
  const tried = useRef(false);
  const wantPlayback = useRef(false);
  const visible = useRef(false);
  const download = useRef<AbortController | null>(null);
  const objectUrl = useRef<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [played, setPlayed] = useState(false);

  const pause = () => {
    wantPlayback.current = false;
    player.current?.pause();
  };

  async function play() {
    const element = player.current;
    if (!element) return;
    tried.current = true;
    try {
      if (!objectUrl.current) {
        if (download.current) return;
        const controller = new AbortController();
        download.current = controller;
        try {
          // Release assets return whole files. A blob lets Safari seek and
          // replay these short clips without an HTTP Range implementation.
          const response = await fetch(video, { signal: controller.signal });
          if (!response.ok) throw new Error("Demo unavailable");
          const blob = await response.blob();
          if (controller.signal.aborted) return;
          objectUrl.current = URL.createObjectURL(blob);
          element.src = objectUrl.current;
        } finally {
          if (download.current === controller) download.current = null;
        }
      }
      if (wantPlayback.current && visible.current) await element.play();
    } catch {
      // Leave the cover and play control visible if loading or autoplay fails.
      setPlaying(false);
    }
  }

  const playInView = useEffectEvent(() => {
    if (!tried.current) wantPlayback.current = true;
    if (wantPlayback.current) void play();
  });

  useEffect(() => {
    const element = player.current;
    if (!element) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const observer = new IntersectionObserver(([entry]) => {
      visible.current = entry.isIntersecting;
      if (!entry.isIntersecting) element.pause();
      if (entry.intersectionRatio >= .5 && !motion.matches) playInView();
    }, { threshold: [0, .5] });
    const onMotionChange = () => { if (motion.matches) pause(); };
    observer.observe(element);
    motion.addEventListener("change", onMotionChange);

    return () => {
      observer.disconnect();
      motion.removeEventListener("change", onMotionChange);
      pause();
      download.current?.abort();
      download.current = null;
      if (objectUrl.current) {
        URL.revokeObjectURL(objectUrl.current);
        objectUrl.current = null;
        element.removeAttribute("src");
      }
    };
  }, [video]);

  return (
    <div className="home-demo home-demo--video">
      <img src={illustration} alt="" width={864} height={576} loading="lazy" decoding="async" />
      <video
        ref={player}
        width={864}
        height={576}
        muted
        playsInline
        preload="none"
        aria-hidden="true"
        data-played={played}
        onPlaying={() => { setPlaying(true); setPlayed(true); }}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          wantPlayback.current = false;
          setPlaying(false);
        }}
        onError={() => {
          setPlaying(false);
          setPlayed(false);
        }}
      />
      <button
        className="home-demo__control"
        type="button"
        aria-label={playing ? t("showcase.pauseDemo", { label }) : common("demoPlay", { label })}
        onClick={() => {
          if (playing) {
            pause();
          } else {
            wantPlayback.current = true;
            void play();
          }
        }}
      >
        {playing ? <Pause size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
      </button>
    </div>
  );
}
