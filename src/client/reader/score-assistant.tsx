import { openChats, type Chat, type Turn } from "./assistant-chats";
import { DefaultChatTransport, type UIMessage } from "ai";
import { assistantResetTime } from "./assistant-reset";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AssistantRegion } from "./assistant-region";
import {
  Square,
  MessagesSquare,
  SquarePen,
  Trash2,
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
    readonly reason:
      "sharedQuota" | "insufficientPoints" | "busy" | "error" | "timeout" | "incomplete" | "limit",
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

// Keep the reader's HTTP status handling, use the standard SDK UI stream decoder.
class ReaderTransport extends DefaultChatTransport<UIMessage> {
  decode(body: ReadableStream<Uint8Array>) {
    return this.processResponseStream(body);
  }
}
const transport = new ReaderTransport();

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
    body: JSON.stringify(selection.parse({ protocol: 3, version, page, ...payload })),
  });
  let status = response.status;
  let data;
  if (response.body && response.headers.get("Content-Type")?.startsWith("text/event-stream")) {
    const reader = transport.decode(response.body).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) throw Error("incomplete");
        if (value.type === "text-delta") delta?.(value.delta);
        if (value.type === "error") throw Error("provider");
        if (value.type === "data-result") {
          const item = value.data as { status: number; data: unknown };
          status = item.status;
          data = item.data;
          break;
        }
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
      if (data?.category === "timeout" || data?.category === "incomplete" || data?.category === "limit")
        throw new QuotaError(quota.data, data.category);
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

function barRange(bars?: Bars | null) {
  return bars?.map((bar) => bar.number).join(",");
}

export default function ScoreAssistant(
  props: Source & {
    onClose: () => void;
    onPractice: () => void;
  },
) {
  const { pdf, version, path, page, onClose } = props;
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
  const [store, setStore] = useState<Awaited<ReturnType<typeof openChats>>>();
  const [id, identify] = useState<string>(() => crypto.randomUUID());
  const [others, list] = useState<Chat[]>([]);
  const [managing, manage] = useState(false);
  const [unsaved, warn] = useState(false);
  const snapshot = useRef<Chat | null>(null);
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
  const [retryIndex, targetTurn] = useState(-1);
  const result = turns.at(retryIndex);
  const [partial, stream] = useState("");

  const responseStart = useRef<HTMLElement>(null);
  const [attempt, retry] = useState(0);
  useLayoutEffect(() => {
    const body = dialog.current?.querySelector(".sa-body");
    const start = responseStart.current;
    if (body && start && result?.failed)
      body.scrollTop += start.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom;
    else if (body && start)
      body.scrollTop =
        turns.length === 1
          ? 0
          : body.scrollTop + start.getBoundingClientRect().top - body.getBoundingClientRect().top;
  }, [result, selecting, full, managing, turns.length]);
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
    if (!source?.proof || !model || clip || error === "denied") {
      snapshot.current = null;
      return;
    }
    const saved = pending && result ? turns.map((t) => (t === result ? { ...t, partial } : t)) : turns;
    snapshot.current = { id, proof: source.proof, model, turns: saved, draft: question };
    if (!pending && store) void store.save(snapshot.current).catch(() => warn(true));
  }, [id, source, model, question, turns, clip, error, pending, result, partial, store]);
  useLayoutEffect(
    () => () => {
      if (store && snapshot.current) void store.save(snapshot.current).catch(() => {});
    },
    [store],
  );
  function activate(chat: Chat | undefined, rest: Chat[], fallback: AssistantModel) {
    manage(false);
    identify(chat?.id ?? crypto.randomUUID());
    setModel(chat?.model ?? fallback);
    list(rest);
    edit(chat?.draft ?? "");
    targetTurn(-1);
    show(chat?.turns ?? []);
    attach("");
    stream("");
    fail(undefined);
  }
  function switchChat(targetId?: string, remove = false) {
    const target = others.find((c) => c.id === targetId);
    if (!model) return;
    const previous = snapshot.current;
    if (active.current) {
      active.current.abort();
      active.current = null;
      setPending(false);
      balance(undefined);
      reconcile();
    }
    if (previous && !remove && store) void store.save(previous).catch(() => warn(true));
    const rest = others.filter((c) => c !== target);
    if (previous && !remove && (previous.turns.length || previous.draft)) rest.unshift(previous);
    else if (store && !remove) void store.remove(id).catch(() => warn(true));
    activate(target, rest, model);
  }
  function deleteChat(chat: Chat) {
    if (!window.confirm(t("assistant.removeChat"))) return;
    if (store) void store.remove(chat.id).catch(() => warn(true));
    if (chat.id === id) switchChat(others[0]?.id, true);
    else list(others.filter((c) => c !== chat));
  }
  useExitLayer(true, "overlay", () => {
    if (managing) manage(false);
    else if (selecting) select(false);
    else if (full) expand(false);
    else onClose();
    return true;
  });
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    void request({ pdf, version, path, page }, signal)
      .then(async (data) => {
        signal.throwIfAborted();
        const current = probe.parse(data);
        const local =
          current.vault && current.proof
            ? await openChats(current.vault, current.proof, current.models).catch(() => undefined)
            : undefined;
        signal.throwIfAborted();
        setStore(local);
        warn(!local);
        balance(current.quota);
        setSource(current);
        const [last, ...rest] = local?.chats ?? [];
        activate(last, rest, current.models[0]);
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
  }, [pdf, version, path, page, attempt]);
  const xml = source?.source === "xml";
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
    show((items) => items.map((turn) => (turn === result ? { ...turn, partial: text } : turn)));
    stream("");
    setPending(false);
    balance(undefined);
    reconcile();
  }
  async function submit(previous?: Turn) {
    const prompt = previous?.question ?? question;
    if (loadingImage || dictating || !source || active.current || !prompt.trim()) return;
    const materials: Choice[] = source.materials.map(({ id, kind, revision }) => ({
      id,
      kind,
      revision,
    }));
    const contextTurns = previous ? turns.slice(0, turns.indexOf(previous)) : turns;
    const localTurns = contextTurns.filter((t) => t.page === page && t.answer);
    const history = localTurns.reduce<History>(
      (items, t) =>
        appendTurn(items, t.bars ? `[MusicXML ${barRange(t.bars)}] ${t.question}` : t.question, t.answer!),
      [],
    );
    const payload = {
      context: source.context,
      history: history.length ? history : undefined,
      region: clip ? (true as const) : undefined,
      model,
      image: clip || undefined,
      materials,
    };
    if (!selection.safeParse({ version, page, question: prompt, ...payload }).success) {
      fail("invalid");
      return;
    }
    const controller = new AbortController();
    refresh.current?.abort();
    active.current = controller;
    const turn: Turn = { page, question: prompt, used: [], bars: null };
    targetTurn(previous ? turns.indexOf(previous) : -1);
    const update = (next: Turn) =>
      show(previous ? turns.map((t) => (t === previous ? next : t)) : [...turns.slice(-29), next]);
    update(turn);
    stream("");
    if (!previous) edit("");
    receivedText.current = "";
    let received = "";
    let frame = 0;
    setPending(true);
    focus(false);
    fail(undefined);
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(40000)]);
      let ticket: string | undefined;
      const send = (call?: typeof sourceCall._output) =>
        request(props, signal, { ...payload, question: prompt, call, ticket }, (text) => {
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
        ticket = data.ticket;
        if (!ticket) throw Error("denied");
        if (call.scorePage) {
          if (clip || call.scorePage > pdf.numPages || call.pdfPage) throw Error("denied");
          payload.image = await pageImage(pdf, call.scorePage, signal);
        } else {
          const pdfs = call.refs.map((ref) => materials[ref - 1]).filter((m) => m?.kind === "pdf");
          if (!call.pdfPage || pdfs.length !== 1) throw Error("denied");
          attachmentPage = call.pdfPage;
          const file = pdfs[0];
          file.page = attachmentPage;
          file.image = await attachmentImage(path, file, attachmentPage, signal);
          if (file.image.length + (payload.image?.length ?? 0) > 600000) throw Error("limit");
        }
        data = await send(call);
      }
      const { info, answer, used, quota, scorePage, scoreIssue } = reply.parse(data);
      signal.throwIfAborted();
      if (info.source === "xml" ? !xml || !!clip : info.source === "pdf" && !payload.image)
        throw Error("denied");
      balance(quota);
      const credits = used.map((i) => {
        const m = source.materials[i];
        return (
          "[" +
          (i + 1) +
          "] " +
          label(m) +
          (m.kind === "markdown"
            ? ""
            : " · " + t("pageNumber", { pageNumber: m.kind === "pdf" ? (attachmentPage ?? 1) : page }))
        );
      });
      update({
        page,
        question: prompt,
        answer,
        scorePage,
        scoreIssue,
        used: credits,
        bars: info.source === "xml" ? info.bars : null,
      });
    } catch (e) {
      if (controller.signal.aborted || active.current !== controller) return;
      const reason = failure(e);
      if (reason === "denied") {
        clear();
        list([]);
        fail("denied");
        return;
      }
      const failed: Turn["failed"] =
        e instanceof QuotaError
          ? e.reason
          : !navigator.onLine
            ? "offline"
            : e instanceof Error && e.name === "TimeoutError"
              ? "timeout"
              : e instanceof Error && (e.message === "parse" || e.message === "incomplete")
                ? e.message
                : reason === "badImage"
                  ? "error"
                  : reason;
      update({ ...turn, partial: received || previous?.partial, failed });
      if (e instanceof QuotaError) balance(e.quota);
      else {
        balance(undefined);
        reconcile();
      }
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
        beginImage(jpeg(canvas));
      } finally {
        bitmap.close();
      }
    } catch {
      fail("badImage");
    } finally {
      loading(false);
    }
  }
  function beginImage(value: string) {
    if (!clip && turns.length) {
      switchChat();
      edit(question);
    } else clear();
    attach(value);
  }
  function clear() {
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
              beginImage(value);
            }
          }}
        />
      ) : (
        <>
          <div className="sa-row">
            <div className="sa-title">
              <button
                className="sa-conversations"
                aria-label={t("assistant.chats")}
                aria-expanded={managing}
                disabled={!source || dictating || loadingImage || error === "denied"}
                onClick={() => manage(!managing)}
              >
                <MessagesSquare size={17} />
                <strong>{t("assistant.title")}</strong>
                <ChevronDown size={13} />
              </button>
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
                        switchChat();
                        setModel(id);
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
          {unsaved && <small role="alert">{t("assistant.unsaved")}</small>}
          {source &&
            error !== "denied" &&
            error !== "off" &&
            (managing ? (
              model && (
                <ChatMenu
                  id={id}
                  chats={[{ id, model, turns, draft: question, proof: source.proof ?? "" }, ...others]}
                  choose={(target) => (target === id ? manage(false) : switchChat(target))}
                  deleteChat={deleteChat}
                />
              )
            ) : (
              <>
                <div className="sa-body">
                  {!clip && !turns.some((turn) => turn.bars) && source.notation === "standalone" && (
                    <small>{t("assistant.standalone")}</small>
                  )}
                  {!clip && source.notation === "ambiguous" && <small>{t("assistant.ambiguous")}</small>}
                  {!clip && source.notation === "oversized" && <small>{t("assistant.oversized")}</small>}
                  {source.source === "pdf" &&
                    (source.reason === "parse" || source.notation === "unsupported") &&
                    !clip && <small>{t("assistant.parse")}</small>}
                  {turns.map((turn, index) => (
                    <section
                      ref={turn === result ? responseStart : null}
                      key={id + ":" + index}
                      aria-live={turn === result ? "polite" : undefined}
                    >
                      {pdf.numPages > 1 && turn.page !== turns[index - 1]?.page && (
                        <small>{t("pageNumber", { pageNumber: turn.page })}</small>
                      )}
                      <p className="sa-user">{turn.question}</p>
                      {turn.scoreIssue && <small>{t(`assistant.${turn.scoreIssue}`)}</small>}
                      {turn.scorePage && (
                        <small>
                          {t("assistant.pdfSource")} · {t("pageNumber", { pageNumber: turn.scorePage })}
                        </small>
                      )}
                      {turn.bars && (
                        <small>
                          {source.notation === "standalone"
                            ? t("assistant.standalone")
                            : t("assistant.xmlSource")}{" "}
                          ·{" "}
                          {turn.bars.length > 3 &&
                          turn.bars.every((b, i, all) => Number(b.number) === Number(all[0].number) + i)
                            ? t("assistant.measure", {
                                n: turn.bars[0].number + "–" + turn.bars.at(-1)!.number,
                              })
                            : turn.bars.map((b) => t("assistant.measure", { n: b.number })).join(" · ")}
                        </small>
                      )}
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
                          ) : turn.failed ? (
                            <div className="sa-failed" role="alert">
                              <span>{t(`assistant.${turn.failed}`, assistantResetTime())}</span>
                              {page === turn.page && (
                                <button
                                  type="button"
                                  disabled={pending || loadingImage || dictating}
                                  onClick={() => void submit(turn)}
                                >
                                  {t("retry")}
                                </button>
                              )}
                            </div>
                          ) : (
                            <small>{t("assistant.stopped")}</small>
                          )}
                        </>
                      )}
                      {turn.used.length > 0 && (
                        <div className="sa-used">
                          <b>{t("assistant.used")}</b>
                          {turn.used.map((credit) => (
                            <div key={credit}>{credit}</div>
                          ))}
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
            ))}
        </>
      )}
    </dialog>
  );
}

function ChatMenu({
  id,
  chats,
  choose,
  deleteChat,
}: {
  id: string;
  chats: Chat[];
  choose: (target?: string) => void;
  deleteChat: (chat: Chat) => void;
}) {
  const t = useMessages("reader");
  return (
    <div className="sa-body sa-chats">
      <button onClick={() => choose()}>
        <SquarePen size={18} />
        {t("assistant.newChat")}
      </button>
      {chats.map((chat) => (
        <div key={chat.id}>
          <button
            aria-pressed={chat.id === id}
            onClick={() => {
              choose(chat.id);
            }}
          >
            <span>{chat.turns[0]?.question || chat.draft || t("assistant.newChat")}</span>
            {chat.id === id && <Check size={16} />}
          </button>
          <button aria-label={t("delete")} onClick={() => deleteChat(chat)}>
            <Trash2 size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}
