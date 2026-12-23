import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Play, Square } from "lucide-react";
import { useMessages } from "../../i18n";
import { voiceKey, type Bars } from "../../shared/score-assistant";
import { RhythmAudioRun } from "../rhythm-practice/audio-run";
import { loadPracticeSoundFont } from "../playback/practice-soundfont";
import { renderExcerpt } from "./assistant-audio";

export function Excerpt({
  bars,
  voice,
  parts,
  audio,
}: {
  bars: Bars;
  voice: string;
  parts?: Record<string, string>;
  audio: RefObject<(() => void) | null>;
}) {
  const t = useMessages("practice");
  const reader = useMessages("reader");
  const keys = [...new Set(bars.flatMap((b) => b.notes.map(voiceKey)))];
  const [key, select] = useState(voice);
  const [bpm, tempo] = useState(84);
  const [loop, repeat] = useState(false);
  const [status, setStatus] = useState<"idle" | "loading" | "playing" | "error">("idle");
  const current = useRef<RhythmAudioRun | null>(null);
  const busy = status === "loading" || status === "playing";
  const stop = useCallback(() => {
    current.current?.close();
    current.current = null;
    setStatus("idle");
  }, []);
  useEffect(() => {
    const blur = () => stop();
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("blur", blur);
      current.current?.close();
      current.current = null;
      if (audio.current === stop) audio.current = null;
    };
  }, [audio, stop]);
  async function play() {
    audio.current?.();
    audio.current = stop;
    const fail = () => {
      stop();
      setStatus("error");
    };
    let run: RhythmAudioRun | undefined;
    try {
      setStatus("loading");
      run = new RhythmAudioRun(fail);
      current.current = run;
      const context = run.context;
      await run.prepare(loadPracticeSoundFont, (font) => {
        const { backing, rate, duration } = renderExcerpt(bars, key, bpm, font);
        const buffer = context.createBuffer(2, Math.ceil(rate * duration), rate);
        let at = 0;
        while (at < buffer.length) {
          const chunk = backing.render(500);
          if (!chunk) break;
          const left = buffer.getChannelData(0),
            right = buffer.getChannelData(1);
          for (let i = 0; i < chunk.samples.length && at < buffer.length; i += 2, at++) {
            left[at] = chunk.samples[i];
            right[at] = chunk.samples[i + 1];
          }
        }
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = loop;
        source.connect(context.destination);
        source.onended = () => {
          if (run === current.current) stop();
        };
        source.start();
        setStatus("playing");
      });
    } catch {
      if (!run || current.current === run) fail();
    }
  }
  return (
    <div className="sa-excerpt">
      <div>
        <select
          aria-label={reader("assistant.voices")}
          value={key}
          onChange={(e) => {
            stop();
            select(e.target.value);
          }}
        >
          {keys.map((k) => (
            <option key={k} value={k}>
              {[parts?.[k.split(".")[0]], k].filter(Boolean).join(" · ")}
            </option>
          ))}
        </select>
        <label>
          <input
            type="checkbox"
            checked={loop}
            onChange={(e) => {
              stop();
              repeat(e.target.checked);
            }}
          />
          {t("loop")}
        </label>
      </div>
      <div className="sa-phrase">
        {bars.map((bar) => (
          <span key={bar.number}>
            <small>{reader("assistant.measure", { n: bar.number })}</small>
            {bar.notes
              .filter((n) => voiceKey(n) === key)
              .map((n) => n.name)
              .join(" ") || "—"}
          </span>
        ))}
      </div>
      <div>
        <input
          type="range"
          aria-label={t("speed")}
          min={48}
          max={160}
          value={bpm}
          onChange={(e) => {
            stop();
            tempo(Number(e.target.value));
          }}
        />
        <output>♩ = {bpm}</output>
        <button type="button" className="sa-primary" onClick={busy ? stop : play}>
          {busy ? <Square size={14} /> : <Play size={15} />}
          {status === "loading" ? t("piano.loading") : busy ? t("standaloneMetronome.stop") : t("play")}
        </button>
      </div>
      {status === "error" && <p role="alert">{t("piano.audioError")}</p>}
    </div>
  );
}
