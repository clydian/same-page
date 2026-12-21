import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AssistantRegion } from "./assistant-region";
import { Plus, ArrowUp, Maximize2, Minimize2, SlidersHorizontal, X } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useMessages } from "../../i18n";
import {
  probe,
  pointBalance,
  sourceCall,
  reply,
  selection,
  appendTurn,
  type History,
  type Checkpoint,
  type Answer,
  type Bars,
  type Material,
  type Provider,
  type Choice,
} from "../../shared/score-assistant";
import { useExitLayer } from "../navigation/navigation-context";
import { AnswerSurface } from "./assistant-surface";
import { loadPdfDocument } from "./pdf-document";
import { Dictation } from "./assistant-dictation";
import "./score-assistant.css";

type Source = { pdf: PDFDocumentProxy; page: number; version: string; path: string };
const modelNames = { gemma: "Gemma 4", openai: "OpenAI" };
class InsufficientPoints extends Error {
  constructor(readonly quota: typeof pointBalance._output) {
    super("insufficientPoints");
  }
}
type Failure = "insufficientPoints" | "denied" | "limit" | "error" | "invalid" | "off";

async function request({ path, version, page }: Source, signal: AbortSignal, payload = {}) {
  const response = await fetch(path + "/assistant", {
    method: "POST",
    signal,
    cache: "no-store",
    redirect: "error",
    headers: { "Content-Type": "application/json", "X-Same-Page-Attachments": "2" },
    body: JSON.stringify(selection.parse({ version, page, ...payload })),
  });
  if (!response.ok) {
    const status = response.status;
    if (status === 429) {
      const data = await response.json().catch(() => null);
      const quota = pointBalance.safeParse(data?.quota);
      if (quota.success) throw new InsufficientPoints(quota.data);
    }
    if (status === 415) throw Error("parse");
    throw Error(
      status === 503
        ? "off"
        : status === 422
          ? "invalid"
          : [401, 403, 404, 409].includes(status)
            ? "denied"
            : [413, 429].includes(status)
              ? "limit"
              : "error",
    );
  }
  return response.json();
}

async function crop(pdf: PDFDocumentProxy, page: number, position: number | null, signal: AbortSignal) {
  const sheet = await pdf.getPage(page);
  signal.throwIfAborted();
  const unit = sheet.getViewport({ scale: 1 });
  const viewport = sheet.getViewport({
    scale: Math.min(1280 / unit.width, (position === null ? 1280 : 1500) / unit.height),
  });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height / (position === null ? 1 : 3));
  const task = sheet.render({
    canvas,
    viewport,
    annotationMode: 0,
    transform: [1, 0, 0, 1, 0, (-(viewport.height - canvas.height) * (position ?? 0)) / 100],
  });
  signal.addEventListener("abort", () => task.cancel(), { once: true });
  await task.promise;
  const image = canvas.toDataURL("image/jpeg", 0.86);
  if (image.length > 600000 || !image.startsWith("data:image/jpeg;base64,")) throw Error("limit");
  return image;
}

function failure(error: unknown): Failure {
  const code = error instanceof Error ? error.message : "";
  return code === "limit" || code === "denied" || code === "off" || code === "invalid" ? code : "error";
}

async function attachmentImage(path: string, attachment: Choice, page: number, signal: AbortSignal) {
  const task = loadPdfDocument(async (signal) => {
    const res = await fetch(
      path + "/attachments/" + encodeURIComponent(attachment.id) + "/file?revision=" + attachment.revision,
      { signal, redirect: "error", cache: "no-store" },
    );
    if (!res.ok || res.headers.get("X-Attachment-Revision") !== String(attachment.revision))
      throw Error("denied");
    return res.arrayBuffer();
  });
  signal.addEventListener("abort", () => void task.destroy(), { once: true });
  try {
    const { document } = await task.promise;
    return await crop(document, page, null, signal);
  } finally {
    await task.destroy();
  }
}

// Extract explicit bar references only. A chord symbol, page or bare number isn't a bar.
function questionMeasures(text: string) {
  const found = new Set<string>();
  const normalized = text
    .normalize("NFKC")
    .replace(/[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九]/g, (value) => {
      const digit = (c: string) => "零一二三四五六七八九".indexOf(c);
      if (!value.includes("十")) return String(digit(value));
      const [tens, ones] = value.split("十");
      return String((tens ? digit(tens) : 1) * 10 + digit(ones));
    });
  for (const match of normalized.matchAll(
    /(?<![A-Ga-g0-9百千零])(?:第\s*)?(\d+)(?:\s*(?:到|至|和|、|[-–—~,])\s*第?\s*(\d+))?\s*(?:小[节節]|마디)|\b(?:measures?|bars?|takte?|mesures?|compases|compás|compassos?|battut[ae])\s+(\d+)(?:\s*(?:and|to|[-–—,])\s*(\d+))?/gi,
  )) {
    for (const n of match.slice(1)) if (n) found.add(n);
  }
  return [...found];
}

function barRange(bars?: Bars | null) {
  return bars?.map((bar) => bar.number).join(",");
}

export default function ScoreAssistant(
  props: Source & { title: string; onClose: () => void; onPractice: () => void },
) {
  const { pdf, version, path, page, onClose } = props;
  const t = useMessages("reader");
  const [source, setSource] = useState<ReturnType<typeof probe.parse>>();
  const [previewing, preview] = useState(false);
  const [position, move] = useState(50);
  const [image, setImage] = useState("");
  const [selected, pick] = useState<Material[]>([]);
  const [provider, setProvider] = useState<Provider>("openai");
  const [full, expand] = useState(false);
  const [selecting, select] = useState(false);
  const [clip, attach] = useState("");
  const [history, remember] = useState<History>([]);
  const [checkpoint, setCheckpoint] = useState<Checkpoint>();
  const [quota, balance] = useState<typeof pointBalance._output>();
  const modal = full || selecting;
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const panel = dialog.current!;
    if (modal) panel.showModal();
    else panel.show();
    return () => panel.close();
  }, [modal]);
  const [settings, configure] = useState(false);
  const [focused, focus] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [question, edit] = useState("");
  const [turns, show] = useState<
    {
      question: string;
      answer: Answer;
      bars: Bars | null;
      used: number[];
      attachmentPage: number | null;
    }[]
  >([]);
  const result = turns.at(-1);
  const responseStart = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // A2UI lays out the reply after the turn is added.
    const frame = requestAnimationFrame(() => {
      const body = dialog.current?.querySelector(".sa-body");
      if (!body) return;
      body.scrollTop = settings || !result ? 0 : body.scrollHeight;
      if (!settings) responseStart.current?.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [result, settings, selecting, full]);
  const [error, fail] = useState<Failure>();
  const [pending, setPending] = useState(false);
  const active = useRef<AbortController | null>(null);
  useExitLayer(true, "overlay", () => {
    if (selecting) select(false);
    else if (full) expand(false);
    else onClose();
    return true;
  });
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    void request({ pdf, version, path, page }, signal)
      .then((data) => {
        signal.throwIfAborted();
        const current = probe.parse(data);
        balance(current.quota);
        setSource(current);
        setProvider(current.providers[0]);
        pick(current.materials);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(failure(e));
      });
    return () => {
      controller.abort();
      active.current?.abort();
    };
  }, [pdf, version, path, page]);
  useEffect(() => {
    if (source?.source !== "pdf") return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void crop(pdf, page, position, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) setImage(data);
        })
        .catch((e) => {
          if (!controller.signal.aborted) fail(failure(e));
        });
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [pdf, page, position, source]);
  const xml = source?.source === "xml";
  const numbers = xml && !clip ? questionMeasures(question) : [];
  async function submit() {
    if (dictating || !source || active.current || !question.trim()) return;
    const materials: Choice[] = selected.map(({ id, kind, revision }) => ({
      id,
      kind,
      revision,
    }));
    const payload = {
      history: history.length ? history : undefined,
      checkpoint,
      region: clip ? (true as const) : undefined,
      provider,
      measures:
        xml && numbers.length ? numbers : !clip && xml ? result?.bars?.map((b) => b.number) : undefined,
      image: clip || (!xml ? image : undefined),
      materials,
    };
    if (!selection.safeParse({ version, page, question, ...payload }).success) {
      fail("invalid");
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    focus(false);
    configure(false);
    fail(undefined);
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(40000)]);
      const send = (call?: typeof sourceCall._output) =>
        request(props, signal, { ...payload, question, call });
      let data = await send();
      let attachmentPage: number | null = null;
      if (data?.call) {
        const call = sourceCall.parse(data.call);
        const pdfs = call.refs.map((ref) => materials[ref - 1]).filter((m) => m?.kind === "pdf");
        if (!call.pdfPage || pdfs.length !== 1) throw Error("denied");
        attachmentPage = call.pdfPage;
        const file = pdfs[0];
        file.page = attachmentPage;
        file.image = await attachmentImage(path, file, attachmentPage, signal);
        if (file.image.length + (payload.image?.length ?? 0) > 600000) throw Error("limit");
        data = await send(call);
      }
      const { info, answer, used, quota, checkpoint: next } = reply.parse(data);
      signal.throwIfAborted();
      if (info.source !== (payload.image ? "pdf" : payload.measures ? "xml" : "materials"))
        throw Error("denied");
      balance(quota);
      if (next) setCheckpoint(next);
      remember(appendTurn(next ? [] : history, question, answer));
      show([
        ...turns,
        { question, answer, used, attachmentPage, bars: info.source === "xml" ? info.bars : null },
      ]);
      edit("");
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e instanceof InsufficientPoints) {
        balance(e.quota);
        fail("insufficientPoints");
      } else if (xml && e instanceof Error && e.message === "parse") {
        setSource({
          source: "pdf",
          reason: "parse",
          materials: source.materials,
          dictation: source.dictation,
          providers: source.providers,
        });
      } else fail(failure(e));
    } finally {
      active.current = null;
      setPending(false);
    }
  }
  function label(m: Material) {
    const kind =
      m.kind === "personal"
        ? t("personalLayer")
        : m.kind === "shared"
          ? t("sharedLayer")
          : m.kind === "pdf"
            ? "PDF"
            : "Markdown";
    return kind + " · " + m.name;
  }
  function clear() {
    remember([]);
    setCheckpoint(undefined);
    show([]);
    fail(undefined);
  }
  function toggle(m: Material, checked: boolean) {
    clear();
    const next = checked ? [...selected, m] : selected.filter((x) => x.id !== m.id);
    pick(next);
  }
  return (
    <dialog
      ref={dialog}
      className="score-assistant"
      data-full={modal || undefined}
      onCancel={(e) => {
        e.preventDefault();
        if (selecting) select(false);
        else expand(false);
      }}
      aria-label={t("assistant.title")}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          if (selecting) select(false);
          else if (full) expand(false);
          else onClose();
        }
      }}
    >
      {selecting ? (
        <AssistantRegion
          pdf={pdf}
          page={page}
          finish={(value) => {
            select(false);
            if (value) {
              clear();
              attach(value);
              configure(false);
            }
          }}
        />
      ) : (
        <>
          <div className="sa-row">
            <strong>{t("assistant.title")}</strong>
            {source && (
              <>
                <select
                  aria-label={t("assistant.model")}
                  value={provider}
                  disabled={pending || dictating || source.providers.length < 2}
                  onChange={(e) => {
                    setProvider(e.target.value as Provider);
                    clear();
                  }}
                >
                  {source.providers.map((p) => (
                    <option key={p} value={p}>
                      {modelNames[p]}
                    </option>
                  ))}
                </select>
                <button
                  aria-label={t("assistant.options")}
                  aria-expanded={settings}
                  onClick={() => configure(!settings)}
                >
                  <SlidersHorizontal size={17} />
                </button>
              </>
            )}
            <button
              aria-label={full ? t("exitFullScreen") : t("readFullScreen")}
              onClick={() => expand(!full)}
            >
              {full ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
            </button>
            <button aria-label={t("close")} onClick={onClose}>
              <X size={19} />
            </button>
          </div>
          {error && <p role="alert">{t(`assistant.${error}`)}</p>}
          {source && error !== "denied" && error !== "off" && (
            <>
              <div className="sa-body">
                {settings && (
                  <div className="sa-materials">
                    <div className="sa-meta">
                      {props.title} · {t("pageNumber", { pageNumber: page })}
                    </div>
                    {quota && (
                      <div>{t("assistant.points", { count: quota.remaining, total: quota.total })}</div>
                    )}
                    {result && (
                      <button
                        disabled={pending}
                        onClick={() => {
                          clear();
                          attach("");
                          configure(false);
                        }}
                      >
                        {t("assistant.clearChat")}
                      </button>
                    )}
                    {source.materials.length > 0 && (
                      <>
                        <small>{t("assistant.scope")}</small>
                        <label>
                          <input
                            type="checkbox"
                            checked={selected.length > 0}
                            disabled={pending}
                            onChange={(e) => {
                              clear();
                              pick(e.target.checked ? source.materials : []);
                            }}
                          />
                          {t("assistant.include")}
                        </label>
                        {source.materials.map((m) => {
                          const checked = selected.some((x) => x.id === m.id);
                          return (
                            <label key={m.id}>
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={pending}
                                onChange={(e) => toggle(m, e.target.checked)}
                              />
                              {label(m)}
                            </label>
                          );
                        })}
                      </>
                    )}
                    <small className="sa-privacy">
                      {t("assistant.privacy")} {source.dictation && t("assistant.voiceNotice")}
                    </small>
                  </div>
                )}
                {!clip &&
                  source.source === "pdf" &&
                  (previewing || settings || result || question || source.reason === "parse") &&
                  !dictating && (
                    <>
                      {source.reason === "parse" && <small>{t("assistant.parse")}</small>}
                      <label className="sa-selection">
                        {t("assistant.region")}
                        <input
                          type="range"
                          min="0"
                          max="100"
                          disabled={pending}
                          value={position}
                          onChange={(e) => {
                            setImage("");
                            move(Number(e.target.value));
                            clear();
                            fail(undefined);
                          }}
                        />
                      </label>
                      {image && <img src={image} alt={t("assistant.region")} />}
                    </>
                  )}
                {turns.map((turn, index) => (
                  <section key={index} aria-live={turn === result ? "polite" : undefined}>
                    <p ref={turn === result ? responseStart : null} className="sa-user">
                      {turn.question}
                    </p>
                    <AnswerSurface
                      answer={turn.answer}
                      archived={turn !== result}
                      bars={turn.bars}
                      onPractice={props.onPractice}
                    />
                    {turn.bars && barRange(turn.bars) !== barRange(turns[index - 1]?.bars) && (
                      <small>
                        {turn.bars.map((b) => t("assistant.measure", { n: b.number })).join(" · ")}
                      </small>
                    )}
                    {turn.used.length > 0 && (
                      <div className="sa-used">
                        <b>{t("assistant.used")}</b>
                        {turn.used.map((i) => {
                          const m = selected[i];
                          return (
                            m && (
                              <div key={i}>
                                [{i + 1}] {label(m)}
                                {m.kind !== "markdown" &&
                                  " · " +
                                    t("pageNumber", {
                                      pageNumber: m.kind === "pdf" ? (turn.attachmentPage ?? 1) : page,
                                    })}
                              </div>
                            )
                          );
                        })}
                      </div>
                    )}
                  </section>
                ))}
              </div>
              {!settings && (focused || question.trim()) && !dictating && (
                <small className="sa-privacy">{t("assistant.privacy")}</small>
              )}
              {clip && (
                <div className="sa-clip">
                  <img src={clip} alt={t("assistant.region")} />
                  <button
                    aria-label={t("close")}
                    disabled={pending}
                    onClick={() => {
                      attach("");
                      clear();
                    }}
                  >
                    <X size={16} />
                  </button>
                </div>
              )}
              {pending ? (
                <button className="sa-primary" onClick={() => active.current?.abort()}>
                  {t("cancel")}
                </button>
              ) : (
                <form
                  onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget)) focus(false);
                  }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submit();
                  }}
                >
                  {!dictating && (
                    <button type="button" aria-label={t("assistant.clip")} onClick={() => select(true)}>
                      <Plus size={19} />
                    </button>
                  )}
                  <input
                    aria-label={t("assistant.submit")}
                    placeholder={t("assistant.submit")}
                    onFocus={() => {
                      focus(true);
                      preview(true);
                    }}
                    hidden={dictating}
                    disabled={dictating}
                    value={question}
                    maxLength={400}
                    onChange={(e) => edit(e.target.value)}
                  />
                  {source.dictation && (
                    <Dictation
                      path={path}
                      version={version}
                      question={question}
                      edit={edit}
                      busy={setDictating}
                    />
                  )}
                  {!dictating && (focused || question.length > 0 || !source.dictation) && (
                    <button
                      className="sa-primary"
                      disabled={!question.trim() || (!xml && !image && !clip)}
                      aria-label={t("assistant.submit")}
                    >
                      <ArrowUp size={18} />
                    </button>
                  )}
                </form>
              )}
            </>
          )}
        </>
      )}{" "}
    </dialog>
  );
}
