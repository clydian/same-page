import { firstAttacks, voiceKey } from "../../shared/score-assistant";
import {
  memo,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useMemo,
  lazy,
  Suspense,
  type RefObject,
} from "react";
import { freshModuleUrl } from "./rejected-import";
import { Excerpt } from "./assistant-excerpt";
import { surface } from "../../shared/assistant-catalog";
import type { Access } from "./assistant-access";
import { connectionUrl } from "../connection/connection";
import { Check, Info, Pause, RefreshCw, CircleHelp, Heart, Play, FileMusic, AudioLines } from "lucide-react";
import { useMessages } from "../../i18n";
import renderer from "@same-page/assistant-ui";
import type { Answer, Bars } from "../../shared/score-assistant";
import { usePianoVoices } from "../piano/use-piano-voices";
import { PianoKeyboard } from "../piano/piano-keyboard";
import { whiteKeys } from "../piano/keyboard-range";
import "../piano/piano.css";

function range(notes: Set<number>) {
  const first = whiteKeys.filter((key) => key.midi <= Math.min(...notes)).length - 1;
  const last = whiteKeys.filter((key) => key.midi <= Math.max(...notes)).length - 1;
  const width = Math.max(10, last - first + 1);
  return {
    start: Math.max(
      0,
      Math.min(first - Math.floor((width - last + first - 1) / 2), whiteKeys.length - width),
    ),
    width,
  };
}

function Movement({ bars }: { bars: Bars }) {
  const t = useMessages("reader");

  const [pair, setPair] = useState(0);
  const lines = bars[pair].notes.map((from) => ({
    from,
    to: bars[pair + 1].notes.find(
      (n) => n.part === from.part && n.voice === from.voice && n.staff === from.staff,
    ),
  }));
  return (
    <>
      {bars.length > 2 && (
        <div className="sa-options">
          {bars.slice(1).map((b, i) => (
            <button key={b.number} aria-pressed={i === pair} onClick={() => setPair(i)}>
              {bars[i].number} → {b.number}
            </button>
          ))}
        </div>
      )}
      <div className="sa-lines" role="group" aria-label={t("assistant.voices")}>
        {lines.reverse().map(
          ({ from, to }) =>
            to && (
              <div key={voiceKey(from)} data-semitone={Math.abs(to.midi - from.midi) === 1 || undefined}>
                <small>{voiceKey(from)}</small>
                <b>{from.name}</b>
                <span>{to.midi > from.midi ? "↗" : to.midi < from.midi ? "↘" : "→"}</span>
                <b>{to.name}</b>
              </div>
            ),
        )}
      </div>
    </>
  );
}
function Keyboard({ bars }: { bars: Bars }) {
  const [index, choose] = useState(0);
  const t = useMessages("reader");
  return (
    <>
      <div className="sa-options">
        {bars.map((bar, i) => (
          <button key={bar.number} aria-pressed={index === i} onClick={() => choose(i)}>
            {t("assistant.measure", { n: bar.number })}
          </button>
        ))}
      </div>
      <Attacks key={index} bar={bars[index]} />
    </>
  );
}
function Attacks({ bar }: { bar: Bars[number] }) {
  const [index, choose] = useState(0);
  const onsets = [...new Set(bar.notes.map((n) => n.onset))];
  return (
    <>
      {onsets.length > 1 && (
        <div className="sa-options sa-onsets">
          {onsets.map((onset, i) => (
            <button key={onset} aria-pressed={i === index} onClick={() => choose(i)}>
              {i + 1}
            </button>
          ))}
        </div>
      )}
      <Chord key={index} bar={{ ...bar, notes: bar.notes.filter((n) => n.onset === onsets[index]) }} />
    </>
  );
}

function Chord({ bar }: { bar: Bars[number] }) {
  const t = useMessages("reader");
  const practice = useMessages("practice");
  const voices = usePianoVoices(useLesson().audio);
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const midi = new Set(bar.notes.map((n) => n.midi));
  function play() {
    window.clearTimeout(timer.current);
    voices.reset();
    midi.forEach((n) => voices.press(-n, n, "lower"));
    timer.current = window.setTimeout(() => midi.forEach((n) => voices.release(-n)), 1400);
  }
  return (
    <>
      <div className="sa-notes">{bar.notes.map((n) => n.name).join("  ·  ")}</div>
      <PianoKeyboard {...range(midi)} row="lower" single voices={voices} marked={midi} />
      <button className="sa-primary" onClick={play}>
        <Play size={16} />
        {voices.loading ? practice("piano.loading") : t("assistant.play")}
      </button>
      {voices.audioError && <p role="alert">{practice("piano.audioError")}</p>}
    </>
  );
}

type Lesson = {
  selection?: string;
  audioFiles: Access["audioFiles"];
  path: string;
  audio: RefObject<(() => void) | null>;
  listening: boolean;
  answer: Answer;
  bars: Bars | null;
  excerpts?: Record<string, Bars>;
  onDraft: (message: string) => void;
  onPractice: () => void;
};
const current = createContext<Lesson | null>(null);
function useLesson() {
  const lesson = useContext(current);
  if (!lesson) throw new Error("missing lesson");
  return lesson;
}

function Image() {
  const { selection } = useLesson();
  const t = useMessages("reader");
  return selection?.startsWith("data:image/jpeg;base64,/9j/") ? (
    <img src={selection} alt={t("assistant.region")} />
  ) : null;
}
function AudioPlayer() {
  const { audioFiles, path, listening, audio } = useLesson();
  const t = useMessages("practice");
  const [id, choose] = useState("");
  const file = audioFiles?.find((f) => f.id === id) ?? audioFiles?.[0];
  if (!listening || !file) return null;
  const src = connectionUrl(
    path + "/attachments/" + encodeURIComponent(file.id) + "/file?revision=" + file.revision,
  );
  return (
    <div className="sa-media">
      <select aria-label={t("audioAttachment")} value={file.id} onChange={(e) => choose(e.target.value)}>
        {audioFiles?.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
      </select>
      <audio
        key={src}
        controls
        preload="none"
        crossOrigin="use-credentials"
        src={src}
        onPlay={() => audio.current?.()}
        aria-label={file.name}
      />
    </div>
  );
}
function Video() {
  const { listening } = useLesson();
  return listening ? <LocalVideo /> : null;
}
function LocalVideo() {
  const t = useMessages("reader");
  const { audio } = useLesson();
  const [clip, setClip] = useState<File>();
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const player = video.current;
    if (!clip || !player) return;
    const url = URL.createObjectURL(clip);
    if (/^blob:[a-zA-Z0-9.:/_+-]+$/.test(url)) player.src = url;
    return () => {
      player.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [clip]);
  return (
    <div className="sa-media">
      <label>
        {t("assistant.localVideo")}
        <input
          type="file"
          accept="video/mp4,video/webm"
          onChange={(e) => {
            const file = e.target.files?.[0];
            setClip(file?.type === "video/mp4" || file?.type === "video/webm" ? file : undefined);
          }}
        />
      </label>
      {clip && <video ref={video} controls playsInline onPlay={() => audio.current?.()} />}
    </div>
  );
}

const ReaderPitch = lazy(() => import("./reader-pitch"));
function Pitch() {
  const { listening } = useLesson();
  const practice = useMessages("practice");
  const [open, toggle] = useState(false);
  return (
    <>
      <button className="sa-tool" aria-expanded={open} onClick={() => toggle(!open)}>
        <AudioLines size={17} />
        {practice("pitchMonitor.title")}
      </button>
      {listening && open && (
        <Suspense fallback={null}>
          <ReaderPitch minimized={false} />
        </Suspense>
      )}
    </>
  );
}
function Practice() {
  const { onPractice } = useLesson();
  const practice = useMessages("practice");
  return (
    <button className="sa-tool" onClick={onPractice}>
      <FileMusic size={17} />
      {practice("practiceScores")}
    </button>
  );
}

// All text blocks in a streamed answer share one import, including after reconnect.
let markdown: Promise<typeof import("./assistant-markdown")> | undefined;
let markdownRetryUrl: string | undefined;
function loadMarkdown() {
  return markdown ??= (markdownRetryUrl
    ? import(/* @vite-ignore */ markdownRetryUrl)
    : import("./assistant-markdown")
  ).catch((error: unknown) => {
    markdown = undefined;
    if (error instanceof TypeError) markdownRetryUrl = freshModuleUrl(/^assistant-markdown-[\w-]+\.js$/);
    throw error;
  });
}

export const Prose = memo(function Prose(props: { text: string; heading?: boolean }) {
  const [Markdown, setMarkdown] = useState<typeof import("./assistant-markdown").default>();
  useEffect(() => {
    let active = true;
    let pending = false;
    let reconnected = false;
    function online() {
      // Connectivity may return before the failed import settles.
      if (pending) reconnected = true;
      else load();
    }
    async function load() {
      pending = true;
      reconnected = false;
      try {
        const module = await loadMarkdown();
        window.removeEventListener("online", online);
        if (active) setMarkdown(() => module.default);
      } catch {
        pending = false;
        if (active && reconnected) void load();
      }
    }
    window.addEventListener("online", online);
    void load();
    return () => {
      active = false;
      window.removeEventListener("online", online);
    };
  }, []);
  return Markdown ? <Markdown {...props} /> : <p style={{ whiteSpace: "pre-wrap" }}>{props.text}</p>;
});
const icons = {
  check: Check,
  info: Info,
  play: Play,
  pause: Pause,
  refresh: RefreshCw,
  help: CircleHelp,
  favorite: Heart,
};
const Render = renderer(
  Prose,
  ({ name }) => {
    const Symbol = icons[name as keyof typeof icons];
    return <Symbol size={18} />;
  },
  { Image, Video, AudioPlayer },
);

export const AnswerSurface = memo(function AnswerSurface(props: Lesson) {
  const t = useMessages("reader");
  const { answer } = props;
  const layouts = useMemo(
    () => answer.surfaces?.filter((layout) => surface.safeParse(layout).success),
    [answer],
  );
  return (
    <current.Provider value={props}>
      {(answer.basis === "visual" || answer.basis === "insufficient") && (
        <small className="sa-basis">{t(`assistant.${answer.basis}`)}</small>
      )}
      <div className="sa-stack">
        {answer.blocks.map((block, i) => {
          const bars = props.excerpts?.[i] ?? props.bars;
          switch (block.type) {
            case "Heading":
            case "Text":
              return <Prose key={i} text={block.text} heading={block.type === "Heading"} />;
            case "Keyboard":
              return (
                bars?.some((b) => b.notes.length) && (
                  <Keyboard key={i} bars={bars.filter((b) => b.notes.length)} />
                )
              );
            case "Movement":
              return bars && bars.length > 1 && <Movement key={i} bars={firstAttacks(bars)} />;
            case "Pitch":
              return <Pitch key={i} />;
            case "Practice":
              return <Practice key={i} />;
            case "Voice":
              return (
                bars &&
                props.listening && (
                  <Excerpt key={i} bars={bars} voice={block.voice} audio={props.audio} parts={answer.parts} />
                )
              );
            // Older saved answers contain a plain checklist.
            case "Tabs":
              return (
                <ul key={i}>
                  {block.steps.map((step, j) => (
                    <li key={j}>{step}</li>
                  ))}
                </ul>
              );
          }
        })}
        {layouts?.map((layout, i) => (
          <Render key={i} layout={layout} onDraft={props.onDraft} />
        ))}
      </div>
    </current.Provider>
  );
});
