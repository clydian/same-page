import {
  memo,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useMemo,
  type RefObject,
} from "react";
import { freshModuleUrl } from "./rejected-import";
import { surface } from "../../shared/assistant-catalog";
import type { Access } from "./assistant-access";
import { connectionUrl } from "../connection/connection";
import { Check, Info, Pause, RefreshCw, CircleHelp, Heart, Play } from "lucide-react";
import { useMessages } from "../../i18n";
import renderer from "@same-page/assistant-ui";
import type { Answer } from "../../shared/score-assistant";
type Lesson = {
  selection?: string;
  audioFiles: Access["audioFiles"];
  path: string;
  audio: RefObject<(() => void) | null>;
  listening: boolean;
  answer: Answer;
  onDraft: (message: string) => void;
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
          switch (block.type) {
            case "Heading":
            case "Text":
              return <Prose key={i} text={block.text} heading={block.type === "Heading"} />;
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
