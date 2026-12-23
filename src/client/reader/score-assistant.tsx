import { openChats, planTurn, type Chat, type Turn } from "./assistant-chats";
import { DefaultChatTransport, type UIMessage } from "ai";
import { assistantResetTime } from "./assistant-reset";
import { useEffectEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AssistantRegion } from "./assistant-region";
import {
  Music2,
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
  | "reattach"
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
    body: JSON.stringify(
      selection.parse({
        protocol: 3,
        version,
        page,
        notationId: null,
        ...payload,
      }),
    ),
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

function failure(error: unknown) {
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

type Access = typeof probe._output & { page: number };

async function inspect(target: Source, signal: AbortSignal, prior?: Access) {
  const data = await request(target, signal);
  const current = probe.parse(data);
  if (
    prior &&
    (prior.vault !== current.vault ||
      prior.proof !== current.proof ||
      prior.models.join() !== current.models.join())
  )
    throw Error("denied");
  return { ...current, page: target.page };
}

function NotationSource({ bars, name }: { bars: Bars; name?: string }) {
  const t = useMessages("reader");
  const range = bars.length > 1 && bars.every((bar, i) => String(Number(bars[0].number) + i) === bar.number);
  const label = range
    ? t("assistant.measure", {
        n: bars[0].number + "–" + bars[bars.length - 1].number,
      })
    : bars.map((bar) => t("assistant.measure", { n: bar.number })).join(" · ");
  if (!name) return <small>{label}</small>;
  return (
    <details className="sa-notation">
      <summary>
        <Music2 size={14} aria-hidden />
        {label}
        <ChevronDown size={14} aria-hidden />
      </summary>
      <small dir="auto">{name}</small>
    </details>
  );
}

export default function ScoreAssistant(
  props: Source & {
    visible: boolean;
    online: boolean;
    onClose: () => void;
    onPractice: () => void;
  },
) {
  const { pdf, version, path, page, onClose, visible, online } = props;
  const t = useMessages("reader");
  const [source, setSource] = useState<Access>();
  const [notationId, chooseNotation] = useState("");
  const [model, setModel] = useState<AssistantModel>();
  const picker = useRef<HTMLDivElement>(null);
  const [full, expand] = useState(false);
  const [selecting, select] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const album = useRef<HTMLInputElement>(null);
  const [loadingImage, loading] = useState(false);
  const [clip, attach] = useState("");
  const [temporary, setTemporary] = useState(false);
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
    if (!visible) return;
    if (modal) panel.showModal();
    else panel.show();
    return () => panel.close();
  }, [modal, visible]);
  const [focused, focus] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [question, edit] = useState("");
  const [turns, show] = useState<Turn[]>([]);
  const [retryIndex, targetTurn] = useState(-1);
  const result = turns.at(retryIndex);
  const [partial, stream] = useState("");

  const [pending, setPending] = useState(false);
  const audio = useRef<(() => void) | null>(null);
  const responseStart = useRef<HTMLElement>(null);
  const [attempt, retry] = useState(0);
  const scroll = useRef({ top: 0, atEnd: true });
  const moving = useRef(false);
  const reading = visible && !managing && !selecting;
  const transcript = useRef<HTMLDivElement>(null);
  const position = useEffectEvent(() => {
    const body = transcript.current;
    if (!body || !reading) return;
    const start = responseStart.current;
    if (start && moving.current) {
      moving.current = false;
      body.scrollTop += start.getBoundingClientRect().top - body.getBoundingClientRect().top;
    } else {
      body.scrollTop = scroll.current.atEnd ? body.scrollHeight : scroll.current.top;
    }
  });
  useLayoutEffect(() => {
    position();
  }, [reading, full, pending, id, partial, clip, focused]);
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
  const active = useRef<AbortController | null>(null);
  const receivedText = useRef("");
  const refresh = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (!source?.proof || !model || error === "denied") {
      snapshot.current = null;
      return;
    }
    const saved =
      pending && result
        ? turns.map((t) => (t === result ? { ...t, partial, failed: "incomplete" as const } : t))
        : turns;
    snapshot.current = {
      id,
      proof: source.proof,
      model,
      notationId,
      turns: saved,
      draft: question,
      clip,
      temporary,
    };
    if (!pending && store) void store.save(snapshot.current).catch(() => warn(true));
  }, [id, source, model, notationId, question, turns, clip, error, pending, result, partial, store, temporary]);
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
    chooseNotation(chat?.notationId ?? "");
    list(rest);
    edit(chat?.draft ?? "");
    targetTurn(-1);
    moving.current = true;
    scroll.current = { top: 0, atEnd: true };
    show(chat?.turns.map((turn) => (turn.id ? turn : { ...turn, id: crypto.randomUUID() })) ?? []);
    attach(chat?.clip ?? "");
    setTemporary(!!chat?.temporary);
    stream("");
    fail(undefined);
  }
  function switchChat(targetId?: string, remove = false) {
    const target = others.find((c) => c.id === targetId);
    if (!model) return;
    const previous = snapshot.current;
    if (active.current) return;
    if (previous && !remove && store) void store.save(previous).catch(() => warn(true));
    const rest = others.filter((c) => c !== target);
    if (previous && !remove && (previous.turns.length || previous.draft || previous.clip))
      rest.unshift(previous);
    else if (store && !remove) void store.remove(id).catch(() => warn(true));
    activate(target, rest, model);
  }
  function deleteChat(chat: Chat) {
    if (!window.confirm(t("assistant.removeChat"))) return;
    if (store) void store.remove(chat.id).catch(() => warn(true));
    if (chat.id === id) switchChat(others[0]?.id, true);
    else list(others.filter((c) => c !== chat));
  }
  useExitLayer(visible, "overlay", () => {
    if (managing) manage(false);
    else if (selecting) select(false);
    else if (full) expand(false);
    else onClose();
    return true;
  });
  function deny() {
    snapshot.current = null;
    setSource(undefined);
    setStore(undefined);
    show([]);
    list([]);
    attach("");
    edit("");
    fail("denied");
  }
  // Page is a request parameter, not a lifetime boundary. Only the first
  // authorized open (or an explicit reset) should choose a local conversation.
  const connection = useEffectEvent(() => ({ target: props, prior: source }));
  useEffect(() => {
    if (!online || active.current) return;
    const controller = new AbortController();
    refresh.current = controller;
    const { target, prior } = connection();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    void inspect(target, signal, prior)
      .then(async (current) => {
        if (!prior) {
          const local =
            current.vault && current.proof
              ? await openChats(current.vault, current.proof, current.models).catch(() => undefined)
              : undefined;
          signal.throwIfAborted();
          setStore(local);
          warn(!local);
          const [last, ...rest] = local?.chats ?? [];
          activate(last, rest, current.models[0]);
        }
        signal.throwIfAborted();
        balance(current.quota);
        setSource(current);
        fail(undefined);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        if (failure(e) === "denied") deny();
        else fail(failure(e));
      });
    return () => controller.abort();
  }, [online, attempt]);
  useLayoutEffect(
    () => () => {
      active.current?.abort();
      refresh.current?.abort();
    },
    [],
  );
  function reconcile() {
    refresh.current?.abort();
    retry((n) => n + 1);
  }
  function stop(reason: "offline" | "stopped" = "stopped") {
    const controller = active.current;
    if (!controller) return;
    active.current = null;
    controller.abort();
    const text = receivedText.current;
    show((items) =>
      items.map((turn) => (turn === result ? { ...turn, partial: text, failed: reason } : turn)),
    );
    stream("");
    setPending(false);
    balance(undefined);
    if (reason !== "offline") reconcile();
  }
  const disconnect = useEffectEvent(() => stop("offline"));
  useEffect(() => {
    const offline = () => disconnect();
    window.addEventListener("offline", offline);
    return () => window.removeEventListener("offline", offline);
  }, []);
  async function submit(previous?: Turn) {
    if (!online || loadingImage || dictating || !source || !model || active.current) return;
    const plan = planTurn(
      turns,
      {
        page,
        question,
        image: clip || undefined,
        notationId: notationId || undefined,
      },
      previous,
    );
    if (!plan) return fail("reattach");
    const { turn, history } = plan;
    if (!turn.question.trim()) return;
    // Capture the page, PDF and model once, including signed image continuations.
    const target = { pdf, version, path, page: turn.page };
    const controller = new AbortController();
    refresh.current?.abort();
    active.current = controller;
    targetTurn(previous ? turns.indexOf(previous) : -1);
    const update = (next: Turn) =>
      show(previous ? turns.map((t) => (t === previous ? next : t)) : [...turns.slice(-29), next]);
    moving.current = true;
    update(turn);
    stream("");
    if (!previous) edit("");
    if (turn.attached) setTemporary(true);
    receivedText.current = previous?.partial ?? "";
    let received = "";
    let frame = 0;
    setPending(true);
    focus(false);
    fail(undefined);
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(40000)]);
      const access = previous || source.page !== turn.page ? await inspect(target, signal, source) : source;
      signal.throwIfAborted();
      if (access !== source) setSource(access);
      const materials: Choice[] = access.materials.map(({ id, kind, revision }) => ({
        id,
        kind,
        revision,
      }));
      const payload = {
        context: access.context,
        notationId: turn.notationId ?? null,
        history,
        region: turn.attached ? (true as const) : undefined,
        model,
        image: turn.image,
        materials,
        question: turn.question,
      };
      if (!selection.safeParse({ version, page: turn.page, ...payload }).success) throw Error("invalid");
      let ticket: string | undefined;
      const send = (call?: typeof sourceCall._output) =>
        request(target, signal, { ...payload, call, ticket }, (text) => {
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
          if (turn.attached || call.scorePage > pdf.numPages || call.pdfPage) throw Error("denied");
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
      if (
        info.source === "xml"
          ? turn.attached ||
            (access.source !== "xml" && !access.notationFiles?.some((file) => file.id === turn.notationId))
          : info.source === "pdf" && !payload.image
      )
        throw Error("denied");
      balance(quota);
      const credits = used.map((i) => {
        const m = access.materials[i];
        return (
          "[" +
          (i + 1) +
          "] " +
          label(m) +
          (m.kind === "markdown"
            ? ""
            : " · " + t("pageNumber", { pageNumber: m.kind === "pdf" ? (attachmentPage ?? 1) : turn.page }))
        );
      });
      update({
        ...turn,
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
        deny();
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
    fail(undefined);
    attach(value);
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
          if (managing) manage(false);
          else if (selecting) select(false);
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
          {!online && <small role="status">{t("assistant.offline")}</small>}
          {online && error && <p role="alert">{t(`assistant.${error}`, assistantResetTime())}</p>}
          {online && !source && !error && (
            <div className="sa-wait" role="status">
              …
            </div>
          )}
          {online && error && !source && (
            <button
              onClick={() => {
                fail(undefined);
                reconcile();
              }}
            >
              {t("retry")}
            </button>
          )}
          {unsaved && <small role="alert">{t("assistant.unsaved")}</small>}
          {source && error !== "denied" && (
            <>
              {managing && model && (
                <ChatMenu
                  id={id}
                  pending={pending}
                  chats={
                    turns.length || question || clip
                      ? [{ id, model, turns, draft: question, proof: source.proof ?? "" }, ...others]
                      : others
                  }
                  choose={(target) => (target === id ? manage(false) : switchChat(target))}
                  deleteChat={deleteChat}
                />
              )}
              <div
                className="sa-body"
                hidden={managing}
                ref={transcript}
                onScroll={(e) => {
                  const { scrollTop, clientHeight, scrollHeight } = e.currentTarget;
                  if (reading && clientHeight)
                    scroll.current = {
                      top: scrollTop,
                      atEnd: scrollHeight - scrollTop - clientHeight < 4,
                    };
                }}
              >
                {!clip && source.notation === "outdated" && <small>{t("assistant.outdated")}</small>}
                {!clip && source.notation === "oversized" && <small>{t("assistant.oversized")}</small>}
                {source.source === "pdf" &&
                  (source.reason === "parse" || source.notation === "unsupported") &&
                  !clip && <small>{t("assistant.parse")}</small>}
                {turns.map((turn, index) => (
                  <section
                    ref={turn === result ? responseStart : null}
                    key={turn.id}
                    aria-live={turn === result ? "polite" : undefined}
                  >
                    {pdf.numPages > 1 &&
                      (index > 0 || turn.page !== page) &&
                      turn.page !== turns[index - 1]?.page && (
                        <small>{t("pageNumber", { pageNumber: turn.page })}</small>
                      )}
                    {turn.attached && <small>{t("assistant.region")}</small>}
                    <p className="sa-user">{turn.question}</p>
                    {turn.scoreIssue && <small>{t(`assistant.${turn.scoreIssue}`)}</small>}
                    {turn.scorePage && (
                      <small>
                        {t("assistant.pdfSource")}
                        {turn.scorePage !== turn.page &&
                          " · " + t("pageNumber", { pageNumber: turn.scorePage })}
                      </small>
                    )}
                    {turn.bars && (
                      <NotationSource
                        bars={turn.bars}
                        name={
                          source.notationFiles?.find((file) =>
                            turn.notationId ? file.id === turn.notationId : source.notationFiles?.length === 1,
                          )?.name
                        }
                      />
                    )}
                    {turn.answer ? (
                      <AnswerSurface
                        answer={turn.answer}
                        listening={reading}
                        audio={audio}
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

                            <button
                              type="button"
                              disabled={!online || pending || loadingImage || dictating}
                              onClick={() => void submit(turn)}
                            >
                              {t("retry")} {turn.page !== page && t("pageNumber", { pageNumber: turn.page })}
                            </button>
                          </div>
                        ) : (
                          <small>{t("assistant.incomplete")}</small>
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
              {!managing && (
                <>
                  {!clip && source.notation === "ambiguous" && (
                    <select
                      aria-label={t("assistant.ambiguous")}
                      className="sa-notation-picker"
                      value={notationId}
                      onChange={(event) => chooseNotation(event.target.value)}
                    >
                      <option value="">{t("assistant.ambiguous")}</option>
                      {source.notationFiles?.map((file) => (
                        <option key={file.id} value={file.id}>
                          {file.name}
                        </option>
                      ))}
                    </select>
                  )}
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
                          fail(undefined);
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
                    {visible && online && source.dictation && !pending && (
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
                        onClick={() => stop()}
                      >
                        <Square size={15} fill="currentColor" />
                      </button>
                    ) : (
                      !dictating &&
                      (focused || question.length > 0 || !source.dictation) && (
                        <button
                          className="sa-primary"
                          disabled={!online || loadingImage || !question.trim()}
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
        </>
      )}
    </dialog>
  );
}

function ChatMenu({
  id,
  chats,
  pending,
  choose,
  deleteChat,
}: {
  id: string;
  chats: Chat[];
  pending: boolean;
  choose: (target?: string) => void;
  deleteChat: (chat: Chat) => void;
}) {
  const t = useMessages("reader");
  return (
    <div className="sa-body sa-chats">
      <button disabled={pending} onClick={() => choose()}>
        <SquarePen size={18} />
        {t("assistant.newChat")}
      </button>
      {chats.map((chat) => (
        <div key={chat.id}>
          <button
            disabled={pending && chat.id !== id}
            aria-pressed={chat.id === id}
            onClick={() => {
              choose(chat.id);
            }}
          >
            <small>{assistantModels[chat.model]}</small>
            <span>{chat.turns[0]?.question || chat.draft || t("assistant.newChat")}</span>
            {chat.id === id && <Check size={16} />}
          </button>
          <button
            disabled={pending && chat.id === id}
            aria-label={t("delete")}
            onClick={() => deleteChat(chat)}
          >
            <Trash2 size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}
