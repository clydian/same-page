import { EventSourceParserStream } from "eventsource-parser/stream";
import { assistantResetTime } from "./assistant-reset";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AssistantRegion } from "./assistant-region";
import {
  Square,
  Check,
  ChevronDown,
  Camera,
  Image,
  Scan,
  Plus,
  ArrowUp,
  Maximize2,
  Minimize2,
  X,
} from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useMessages } from "../../i18n";
import {
  probe,
  assistantModels,
  type AssistantModel,
  pointMultiplier,
  questionLimit,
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
  type Choice,
} from "../../shared/score-assistant";
import { useExitLayer } from "../navigation/navigation-context";
import { AnswerSurface, Prose } from "./assistant-surface";
import { loadPdfDocument } from "./pdf-document";
import { Dictation } from "./assistant-dictation";
import "./score-assistant.css";

type Source = {
  pdf: PDFDocumentProxy;
  page: number;
  version: string;
  path: string;
};

const descriptions = {
  "@cf/google/gemma-4-26b-a4b-it": "assistant.basic",
  "gpt-6-luna": "assistant.everyday",
  "gpt-6.1-terra": "assistant.deep",
} as const;

function remainingPercent({ remaining, total }: typeof pointBalance._output) {
  if (remaining === 0) return "0";
  if (remaining >= total) return "100";
  return String(Math.floor((remaining * 100) / total) || "<1");
}

class QuotaError extends Error {
  constructor(
    readonly quota: typeof pointBalance._output | undefined,
    readonly reason: "sharedQuota" | "insufficientPoints" | "busy" | "error",
  ) {
    super(reason);
  }
}
type Failure =
  | "busy"
  | "sharedQuota"
  | "badImage"
  | "insufficientPoints"
  | "denied"
  | "limit"
  | "error"
  | "invalid"
  | "off";

async function request(
  { path, version, page }: Source,
  signal: AbortSignal,
  payload = {},
  delta?: (text: string) => void,
) {
  const response = await fetch(path + "/assistant", {
    method: "POST",
    signal,
    cache: "no-store",
    redirect: "error",
    headers: {
      Accept: "text/event-stream",
      "Content-Type": "application/json",
      "X-Same-Page-Attachments": "2",
    },
    body: JSON.stringify(selection.parse({ version, page, ...payload })),
  });
  let status = response.status;
  let data;
  if (response.body && response.headers.get("Content-Type")?.startsWith("text/event-stream")) {
    const reader = response.body
      .pipeThrough(new TextDecoderStream())
      .pipeThrough(new EventSourceParserStream({ maxBufferSize: 262144 }))
      .getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) throw Error("incomplete");
        const item = JSON.parse(value.data);
        if (value.event === "delta" && typeof item === "string") delta?.(item);
        else if (value.event === "result") {
          status = item.status;
          data = item.data;
          break;
        } else throw Error("event");
      }
    } catch (error) {
      void reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
  } else data = await response.json().catch(() => null);
  signal.throwIfAborted();
  if (status !== 200) {
    if (status === 429 || status === 502) {
      const quota = pointBalance.safeParse(data?.quota);
      if (data?.busy) throw new QuotaError(quota.data, "busy");
      if (data?.sharedQuota === true) throw new QuotaError(quota.data, "sharedQuota");
      if (quota.success) throw new QuotaError(quota.data, status === 429 ? "insufficientPoints" : "error");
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
  return data;
}

async function pageImage(pdf: PDFDocumentProxy, page: number, signal: AbortSignal) {
  const sheet = await pdf.getPage(page);
  signal.throwIfAborted();
  const unit = sheet.getViewport({ scale: 1 });
  const viewport = sheet.getViewport({
    scale: Math.min(1280 / unit.width, 1280 / unit.height),
  });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const task = sheet.render({
    canvas,
    viewport,
    annotationMode: 0,
  });
  signal.addEventListener("abort", () => task.cancel(), { once: true });
  await task.promise;
  return jpeg(canvas);
}

function jpeg(canvas: HTMLCanvasElement) {
  for (const quality of [0.86, 0.65, 0.45]) {
    const image = canvas.toDataURL("image/jpeg", quality);
    if (image.length <= 600000 && image.startsWith("data:image/jpeg;base64,")) return image;
  }
  throw Error("limit");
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
    return await pageImage(document, page, signal);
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

type Turn = {
  question: string;
  answer?: Answer;
  partial?: string;
  bars: Bars | null;
  used: number[];
  attachmentPage: number | null;
};
export type Conversation = {
  context: string;
  model: AssistantModel;
  turns: Turn[];
  history: History;
  draft: string;
};

export default function ScoreAssistant(
  props: Source & {
    conversations: RefObject<Map<number, Conversation>>;
    onClose: () => void;
    onPractice: () => void;
  },
) {
  const { pdf, version, path, page, onClose, conversations } = props;
  const t = useMessages("reader");
  const [source, setSource] = useState<ReturnType<typeof probe.parse>>();
  const [model, setModel] = useState<AssistantModel>();
  const picker = useRef<HTMLDivElement>(null);
  const [full, expand] = useState(false);
  const [selecting, select] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const album = useRef<HTMLInputElement>(null);
  const [loadingImage, loading] = useState(false);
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
  const [focused, focus] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [question, edit] = useState("");
  const [turns, show] = useState<Turn[]>([]);
  const result = turns.at(-1);
  const [partial, stream] = useState("");

  const responseStart = useRef<HTMLParagraphElement>(null);
  const [attempt, retry] = useState(0);
  useLayoutEffect(() => {
    const body = dialog.current?.querySelector(".sa-body");
    const start = responseStart.current;
    if (body && start) body.scrollTop += start.getBoundingClientRect().top - body.getBoundingClientRect().top;
  }, [result, selecting, full]);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const panel = dialog.current!;
    function resize() {
      panel.toggleAttribute("data-keyboard", viewport!.height < innerHeight - 90);
      panel.style.setProperty("--sa-height", viewport!.height + "px");
      panel.style.setProperty("--sa-top", viewport!.offsetTop + "px");
    }
    resize();
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", resize);
    };
  }, []);
  const [error, fail] = useState<Failure>();
  const [pending, setPending] = useState(false);
  const active = useRef<AbortController | null>(null);
  const receivedText = useRef("");
  const refresh = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const pages = conversations.current;
    if (error === "denied") {
      pages.clear();
      return;
    }
    if (!source?.context || !model || clip) return;
    // Refresh recency only for pages with a conversation or an unsent draft.
    pages.delete(page);
    if (!turns.length && !question) return;
    const saved = pending && result && partial ? [...turns.slice(0, -1), { ...result, partial }] : turns;
    pages.set(page, { context: source.context, model, history, draft: question, turns: saved });
    if (pages.size > 8) pages.delete(pages.keys().next().value!);
  }, [source, model, history, question, turns, conversations, page, clip, error, pending, result, partial]);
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
        const saved = conversations.current.get(page);
        const restored =
          saved && saved.context === current.context && current.models.includes(saved.model)
            ? saved
            : undefined;
        setModel(restored?.model ?? current.models[0]);
        setCheckpoint(undefined);
        show(restored?.turns ?? []);
        remember(restored?.history ?? []);
        edit(restored?.draft ?? "");
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          fail(failure(e));
        }
      });
    return () => {
      controller.abort();
      active.current?.abort();
      refresh.current?.abort();
    };
  }, [pdf, version, path, page, attempt, conversations]);
  const xml = source?.source === "xml";
  const numbers = xml && !clip ? questionMeasures(question) : [];
  function reconcile() {
    const check = new AbortController();
    refresh.current = check;
    void request(props, AbortSignal.any([check.signal, AbortSignal.timeout(12000)]))
      .then((data) => {
        if (check.signal.aborted) return;
        const current = probe.parse(data);
        if (current.context !== source?.context) throw Error("denied");
        balance(current.quota);
      })
      .catch((e) => {
        if (!check.signal.aborted && failure(e) === "denied") {
          clear();
          fail("denied");
        }
      });
  }
  function stop() {
    const controller = active.current;
    if (!controller) return;
    active.current = null;
    controller.abort();
    const text = receivedText.current;
    show((items) => items.map((turn, i) => (i === items.length - 1 ? { ...turn, partial: text } : turn)));
    stream("");
    setPending(false);
    balance(undefined);
    reconcile();
  }
  async function submit() {
    if (loadingImage || dictating || !source || active.current || !question.trim()) return;
    const materials: Choice[] = source.materials.map(({ id, kind, revision }) => ({
      id,
      kind,
      revision,
    }));
    const previous = [...turns].reverse().find((t) => t.answer);
    const pageQuestion =
      /这(?:一)?[页张]|本页|当前页|這(?:一)?[頁張]|本頁|目前頁|\b(?:this|current) page\b/i.test(question);
    const payload = {
      context: source.context,
      history: history.length ? history : undefined,
      checkpoint,
      region: clip ? (true as const) : undefined,
      model,
      measures:
        xml && numbers.length
          ? numbers
          : !clip && xml && !pageQuestion
            ? previous?.bars?.map((b) => b.number)
            : undefined,
      image: clip || undefined,
      materials,
    };
    if (!selection.safeParse({ version, page, question, ...payload }).success) {
      fail("invalid");
      return;
    }
    const controller = new AbortController();
    refresh.current?.abort();
    active.current = controller;
    const turn = { question, used: [], attachmentPage: null, bars: null };
    const earlier = turns.slice(-29);
    show([...earlier, turn]);
    stream("");
    edit("");
    receivedText.current = "";
    let received = "";
    let frame = 0;
    setPending(true);
    focus(false);
    fail(undefined);
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(40000)]);
      if (!payload.measures && !clip) payload.image = await pageImage(pdf, page, signal);
      const send = (call?: typeof sourceCall._output) =>
        request(props, signal, { ...payload, question, call }, (text) => {
          if (active.current !== controller) return;
          received += text;
          if (received.length > 12000) throw Error("limit");
          receivedText.current = received;
          if (!frame)
            frame = requestAnimationFrame(() => {
              frame = 0;
              if (active.current === controller) stream(received);
            });
        });
      let data = await send();
      let attachmentPage: number | null = null;
      signal.throwIfAborted();
      if (data?.call) {
        balance(pointBalance.optional().parse(data.quota));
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
        ...earlier,
        { question, answer, used, attachmentPage, bars: info.source === "xml" ? info.bars : null },
      ]);
    } catch (e) {
      if (controller.signal.aborted || active.current !== controller) return;
      show(received ? [...earlier, { ...turn, partial: received }] : turns);
      edit((draft) => draft || question);
      if (failure(e) === "denied") clear();
      if (
        !(e instanceof QuotaError) &&
        failure(e) === "error" &&
        !(e instanceof Error && e.message === "parse")
      ) {
        balance(undefined);
        reconcile();
      }
      if (e instanceof QuotaError) {
        balance(e.quota);
        fail(e.reason);
      } else if (xml && e instanceof Error && e.message === "parse") {
        setSource({
          context: source.context,
          source: "pdf",
          reason: "parse",
          materials: source.materials,
          dictation: source.dictation,
          models: source.models,
        });
      } else fail(failure(e));
    } finally {
      cancelAnimationFrame(frame);
      if (active.current === controller) {
        active.current = null;
        setPending(false);
        stream("");
      }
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
  async function addPhoto(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    if (!/^image\/(jpeg|png|webp|heic|heif|avif)$/i.test(file.type) || file.size > 20 * 1024 * 1024)
      return fail("badImage");
    loading(true);
    try {
      const bitmap = await createImageBitmap(file);
      try {
        const canvas = document.createElement("canvas");
        const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        attach(jpeg(canvas));
        clear();
      } finally {
        bitmap.close();
      }
    } catch {
      fail("badImage");
    } finally {
      loading(false);
    }
  }
  function clear() {
    conversations.current.delete(page);
    remember([]);
    setCheckpoint(undefined);
    show([]);
    fail(undefined);
  }
  return (
    <dialog
      ref={dialog}
      className="score-assistant"
      data-full={modal || undefined}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) focus(false);
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (selecting) select(false);
        else expand(false);
      }}
      aria-label={t("assistant.title")}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          if (dialog.current?.querySelector(":popover-open")) {
            e.stopPropagation();
            return;
          }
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
            }
          }}
        />
      ) : (
        <>
          <div className="sa-row">
            <div className="sa-title">
              <strong>{t("assistant.title")}</strong>{" "}
              {(quota || pdf.numPages > 1) && (
                <small>
                  {[
                    pdf.numPages > 1 && t("pageNumber", { pageNumber: page }),
                    quota && t("assistant.remaining", { percent: remainingPercent(quota) }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              )}
            </div>
            {source && model && (
              <>
                <button
                  className="sa-model"
                  type="button"
                  aria-label={t("assistant.model") + " · " + assistantModels[model]}
                  disabled={pending || dictating}
                  popoverTarget="sa-models"
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const style = picker.current!.style;
                    style.right = Math.max(12, innerWidth - rect.right - 68) + "px";
                    const below = innerHeight - rect.bottom > 215;
                    style.top = below ? rect.bottom + 4 + "px" : "auto";
                    style.bottom = below ? "auto" : innerHeight - rect.top + 4 + "px";
                  }}
                >
                  {assistantModels[model].replace(/^GPT-[\d.]+ /, "")}
                  <ChevronDown size={14} />
                </button>
                <div
                  id="sa-models"
                  popover="auto"
                  ref={picker}
                  className="sa-models"
                  role="group"
                  aria-label={t("assistant.model")}
                >
                  {source.models.map((id) => (
                    <button
                      type="button"
                      key={id}
                      aria-pressed={id === model}
                      onClick={() => {
                        picker.current!.hidePopover();
                        if (id === model) return;
                        setModel(id);
                        clear();
                      }}
                    >
                      <span>
                        {assistantModels[id]}
                        <small>{t(descriptions[id])}</small>
                      </span>
                      <b>{pointMultiplier(id)}×</b>
                      <Check size={16} />
                    </button>
                  ))}
                </div>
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
          {error && <p role="alert">{t(`assistant.${error}`, assistantResetTime())}</p>}
          {!source && !error && (
            <div className="sa-wait" role="status">
              …
            </div>
          )}
          {error && (!source || error === "denied" || error === "off") && (
            <button
              onClick={() => {
                setSource(undefined);
                fail(undefined);
                attach("");
                edit("");
                retry((n) => n + 1);
              }}
            >
              {t("retry")}
            </button>
          )}
          {source && error !== "denied" && error !== "off" && (
            <>
              <div className="sa-body">
                {source.source === "pdf" && source.reason === "parse" && !clip && (
                  <small>{t("assistant.parse")}</small>
                )}
                {turns.map((turn, index) => (
                  <section key={index} aria-live={turn === result ? "polite" : undefined}>
                    <p ref={turn === result ? responseStart : null} className="sa-user">
                      {turn.question}
                    </p>
                    {turn.answer ? (
                      <AnswerSurface
                        answer={turn.answer}
                        archived={turn !== result}
                        bars={turn.bars}
                        onPractice={props.onPractice}
                      />
                    ) : (
                      <>
                        {(turn.partial || (pending && turn === result && partial)) && (
                          <Prose text={turn.partial || partial} />
                        )}
                        {pending && turn === result ? (
                          <div className="sa-wait" role="status">
                            …
                          </div>
                        ) : (
                          <small>{t("assistant.stopped")}</small>
                        )}
                      </>
                    )}
                    {turn.bars && barRange(turn.bars) !== barRange(turns[index - 1]?.bars) && (
                      <small>
                        {turn.bars.map((b) => t("assistant.measure", { n: b.number })).join(" · ")}
                      </small>
                    )}
                    {turn.used.length > 0 && (
                      <div className="sa-used">
                        <b>{t("assistant.used")}</b>
                        {turn.used.map((i) => {
                          const m = source.materials[i];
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
              {(focused || question.trim()) && !dictating && (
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
              <input
                hidden
                ref={camera}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={(e) => void addPhoto(e.currentTarget)}
              />
              <input
                hidden
                ref={album}
                type="file"
                accept="image/*"
                onChange={(e) => void addPhoto(e.currentTarget)}
              />
              <div id="sa-images" popover="auto" ref={menu} className="sa-images">
                <button
                  type="button"
                  onClick={() => {
                    menu.current!.hidePopover();
                    camera.current!.click();
                  }}
                >
                  <Camera size={18} />
                  {t("assistant.camera")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    menu.current!.hidePopover();
                    album.current!.click();
                  }}
                >
                  <Image size={18} />
                  {t("assistant.album")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    menu.current!.hidePopover();
                    select(true);
                  }}
                >
                  <Scan size={18} />
                  {t("assistant.crop")}
                </button>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void submit();
                }}
              >
                {!dictating && (
                  <button
                    type="button"
                    aria-label={t("assistant.add")}
                    popoverTarget="sa-images"
                    disabled={pending || loadingImage}
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const panel = menu.current!;
                      panel.style.left = rect.left + "px";
                      panel.style.bottom = innerHeight - rect.top + 6 + "px";
                    }}
                  >
                    <Plus size={19} />
                  </button>
                )}
                <input
                  aria-label={t("assistant.submit")}
                  placeholder={t("assistant.submit")}
                  onFocus={() => {
                    focus(true);
                  }}
                  hidden={dictating}
                  disabled={dictating}
                  value={question}
                  maxLength={questionLimit}
                  onChange={(e) => edit(e.target.value)}
                />
                {source.dictation && !pending && (
                  <Dictation
                    path={path}
                    version={version}
                    question={question}
                    edit={edit}
                    busy={setDictating}
                  />
                )}
                {pending ? (
                  <button
                    key="stop"
                    type="button"
                    className="sa-primary"
                    aria-label={t("assistant.stopAnswer")}
                    onClick={stop}
                  >
                    <Square size={15} fill="currentColor" />
                  </button>
                ) : (
                  !dictating &&
                  (focused || question.length > 0 || !source.dictation) && (
                    <button
                      className="sa-primary"
                      disabled={loadingImage || !question.trim()}
                      aria-label={t("assistant.submit")}
                    >
                      <ArrowUp size={18} />
                    </button>
                  )
                )}
              </form>
            </>
          )}
        </>
      )}
    </dialog>
  );
}
