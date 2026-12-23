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
  type ComponentType,
  type RefObject,
} from "react";
import { Play, FileMusic, AudioLines } from "lucide-react";
import { useMessages } from "../../i18n";
import renderer from "@same-page/assistant-ui";
import type { Answer, Widget, Bars } from "../../shared/score-assistant";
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
  audio: RefObject<(() => void) | null>;
  listening: boolean;
  answer: Answer;
  bars: Bars | null;
  onPractice: () => void;
};
const current = createContext<Lesson | null>(null);
function useLesson() {
  const lesson = useContext(current);
  if (!lesson) throw new Error("missing lesson");
  return lesson;
}

// Only single, unambiguous, same-part events are playable by voice.
function Voice() {
  const { bars, answer, audio } = useLesson();
  const t = useMessages("reader");
  const practice = useMessages("practice");
  const piano = usePianoVoices(audio);
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const voice = answer.blocks.find((b) => b.type === "Voice")?.voice;
  const attacks = firstAttacks(bars ?? []);
  const qualified = attacks.some((b) => b.notes.some((n) => voiceKey(n) === voice));
  const matches = attacks.map((b) => b.notes.filter((n) => (qualified ? voiceKey(n) : n.voice) === voice));
  if (
    !matches ||
    matches.length < 2 ||
    matches.some((m) => m.length !== 1) ||
    matches[0][0].part !== matches[1][0].part ||
    matches[0][0].staff !== matches[1][0].staff
  )
    return <p role="alert">{t("assistant.error")}</p>;
  const notes = matches.map((m) => m[0]);
  function play(n: number) {
    clearTimeout(timer.current);
    piano.reset();
    piano.press(-n, n, "lower");
    timer.current = window.setTimeout(() => piano.release(-n), 1000);
  }
  return (
    <>
      <div className="sa-voice">
        {notes.map((note, i) => (
          <button key={i} data-note={note.midi} onClick={() => play(note.midi)}>
            <Play size={16} />
            {note.name}
            <small>{t("assistant.measure", { n: bars![i].number })}</small>
          </button>
        ))}
      </div>
      <PianoKeyboard
        {...range(new Set(notes.map((n) => n.midi)))}
        row="lower"
        single
        voices={piano}
        marked={new Set(notes.map((n) => n.midi))}
      />
      {piano.audioError && <p role="alert">{practice("piano.audioError")}</p>}
    </>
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

function fromBars(View: ComponentType<{ bars: Bars }>) {
  return function Passage() {
    const { bars } = useLesson();
    return bars ? <View bars={bars} /> : null;
  };
}

// Adapters only receive these zero-argument views and whitelisted names.
// Score data, capabilities and permission prompts never enter layout messages.
const widgets: Record<Widget, ComponentType> = {
  Movement: fromBars(({ bars }) => <Movement bars={firstAttacks(bars)} />),
  Keyboard: fromBars(({ bars }) => <Keyboard bars={bars.filter((b) => b.notes.length)} />),
  Voice,
  Pitch,
  Practice,
};
export const Prose = memo(function Prose(props: { text: string; heading?: boolean }) {
  const [Markdown, setMarkdown] = useState<typeof import("./assistant-markdown").default>();
  useEffect(() => {
    let active = true;
    // Keep streamed answers readable if the optional renderer cannot load.
    function load() {
      void import("./assistant-markdown").then(
        module => { if (active) setMarkdown(() => module.default); },
        () => { if (active) window.addEventListener("online", load, { once: true }); },
      );
    }
    load();
    return () => {
      active = false;
      window.removeEventListener("online", load);
    };
  }, []);
  return Markdown ? <Markdown {...props} /> : <p style={{ whiteSpace: "pre-wrap" }}>{props.text}</p>;
});
const Render = renderer(widgets, Prose);

export const AnswerSurface = memo(function AnswerSurface(props: Lesson) {
  const t = useMessages("reader");
  const labels = useMemo(
    () => ({
      steps: t("assistant.steps"),
      rating: t("assistant.rating"),
      defaults: [t("assistant.listen"), t("assistant.repeat")],
    }),
    [t],
  );
  return (
    <current.Provider value={props}>
      {(props.answer.basis === "visual" || props.answer.basis === "insufficient") && (
        <small className="sa-basis">{t(`assistant.${props.answer.basis}`)}</small>
      )}
      <Render answer={props.answer} labels={labels} />
    </current.Provider>
  );
});
