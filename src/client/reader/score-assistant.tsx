import { prepareQuality, startQuality, saveQuality } from "./assistant-quality";
import { openChats, planTurn, type Chat, type Turn } from "./assistant-chats";
import { answerTurn, ContextChanged, failure, jpeg, QuotaError, type Source } from "./assistant-request";
import { accessChange, inspect, visibleModels, type Access } from "./assistant-access";
import { useAssistantSnapshot } from "./use-assistant-snapshot";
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
import { useMessages } from "../../i18n";
import {
  answerBuffer,
  assistantModels,
  assistantStreamMs,
  type AssistantModel,
  pointMultiplier,
  questionLimit,
  pointBalance,
  type Bars,
  type Material,
} from "../../shared/score-assistant";
import { useExitLayer } from "../navigation/navigation-context";
import { AnswerSurface, Prose } from "./assistant-surface";
import { Dictation } from "./assistant-dictation";
import "./score-assistant.css";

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

type Failure =
  | "sourcesChanged"
  | "modelChanged"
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
    user?: string | null;
    fileName?: string;
    visible: boolean;
    online: boolean;
    onClose: () => void;
  },
) {
  const { pdf, version, path, page, onClose, visible, online } = props;
  const t = useMessages("reader");
  const [source, setSource] = useState<Access>();
  const [notationId, chooseNotation] = useState("");
  const [model, setModel] = useState<AssistantModel>();
  const unavailable = source && model && !source.models.includes(model);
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
  const composer = useRef<HTMLTextAreaElement>(null);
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
  const [error, fail] = useState<Failure>();
  const reading = visible && !managing && !selecting && !!source && error !== "denied";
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
  }, [reading, full, pending, id, partial]);
  useLayoutEffect(() => {
    const body = transcript.current;
    if (!body || !reading) return;
    // Keep the latest line in view as the composer or keyboard resizes.
    const field = composer.current;
    const observer = new ResizeObserver((entries) => {
      if (scroll.current.atEnd) body.scrollTop = body.scrollHeight;
      if (
        field && entries.some((entry) => entry.target === field) &&
        field === document.activeElement && field.selectionStart === field.value.length
      ) field.scrollTop = field.scrollHeight;
    });
    observer.observe(body);
    if (field) observer.observe(field);
    return () => observer.disconnect();
  }, [reading]);
  useLayoutEffect(() => {
    const field = composer.current;
    if (!field || CSS.supports("field-sizing", "content")) return;
    // Older WebKit only sizes a textarea by its rows.
    const fit = () => {
      const top = field.scrollTop;
      field.style.height = "auto";
      field.style.height = field.scrollHeight + "px";
      field.scrollTop = top;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [question, reading, full, dictating, pending]);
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
  const active = useRef<AbortController | null>(null);
  const receivedText = useRef("");
  const refresh = useRef<AbortController | null>(null);
  const { readSnapshot, clearSnapshot } = useAssistantSnapshot(
    store,
    {
      id,
      proof: source?.proof,
      model,
      notationId,
      draft: question,
      turns,
      clip,
      temporary,
      pending,
      result,
      partial,
    },
    warn,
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
    const previous = readSnapshot();
    if (active.current) return;
    if (previous && !remove && store) void store.save(previous).catch(() => warn(true));
    const rest = others.filter((c) => c !== target);
    if (previous && !remove && (previous.turns.length || previous.draft || previous.clip))
      rest.unshift(previous);
    else if (store && !remove) void store.remove(id).catch(() => warn(true));
    activate(target, rest, unavailable && source ? source.models[0] : model);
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
    clearSnapshot();
    select(false);
    manage(false);
    setModel(undefined);
    balance(undefined);
    setSource(undefined);
    setStore(undefined);
    show([]);
    list([]);
    attach("");
    edit("");
    fail("denied");
  }
  // A changed catalog invalidates old evidence. Never silently resend an
  // edited question or switch its provider. Keep local input for review.
  function acceptAccess(prior: Access, current: Access, submitted?: string) {
    const change = accessChange(prior, current, model);
    if (change === "denied") {
      deny();
      return false;
    }
    setSource(current);
    balance(current.quota);
    if (change === "unchanged" || change === "paused") {
      if (prior.models.join() !== current.models.join())
        list((chats) => chats.filter((chat) => visibleModels(current).includes(chat.model)));
      if (change === "paused") {
        // A send or retry may already have staged a turn before the probe returned.
        show(turns);
        if (submitted) edit((draft) => draft || submitted);
        return false;
      }
      return true;
    }
    clearSnapshot();
    identify(crypto.randomUUID());
    setModel(change === "modelChanged" ? current.models[0] : model);
    chooseNotation("");
    show([]);
    list([]);
    targetTurn(-1);
    manage(false);
    setTemporary(false);
    if (submitted) edit((draft) => draft || submitted);
    fail(change);
    return false;
  }
  const refreshAccess = useEffectEvent(acceptAccess);
  const denyRefresh = useEffectEvent(deny);
  // Page is a request parameter, not a lifetime boundary. Only the first
  // authorized open (or an explicit reset) should choose a local conversation.
  const connection = useEffectEvent(() => ({ target: props, prior: source }));
  useEffect(() => {
    if (!online || active.current) return;
    const controller = new AbortController();
    refresh.current = controller;
    const { target, prior } = connection();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    void inspect(target, signal)
      .then(async (current) => {
        signal.throwIfAborted();
        if (prior) {
          if (refreshAccess(prior, current)) fail(undefined);
          return;
        }
        const local =
          current.vault && current.proof
            ? await openChats(current.vault, current.proof, visibleModels(current)).catch(() => undefined)
            : undefined;
        signal.throwIfAborted();
        setStore(local);
        warn(!local);
        const [last, ...rest] = local?.chats ?? [];
        activate(last, rest, current.models[0]);
        balance(current.quota);
        setSource(current);
        fail(undefined);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        if (failure(e) === "denied") denyRefresh();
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
    controller.abort(reason);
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
    if (!online || loadingImage || dictating || !source || !model || unavailable || active.current) return;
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
    const capture =
      source.quality && props.user && turn.id
        ? startQuality(
            id,
            turn,
            model,
            history?.length ?? 0,
            !!previous,
            turns.some((t) => t.attached || t.used.length > 0),
          )
        : undefined;
    const record = capture?.record;
    let catalog: Access | undefined;
    let responseAnswer: Turn["answer"];
    // Capture the page, PDF and model once, including signed image continuations.
    const target = { pdf, version, path, page: turn.page };
    const controller = new AbortController();
    refresh.current?.abort();
    active.current = controller;
    targetTurn(previous ? turns.indexOf(previous) : -1);
    // Keep a usable partial answer mounted while retrying. Only a complete replacement
    // can retire its controls, evidence and playback state.
    const retained = previous?.answer ? previous : undefined;
    const update = (next: Turn) => {
      const visibleTurn = retained && next.failed ? { ...retained, failed: next.failed } : next;
      show(previous ? turns.map((t) => (t === previous ? visibleTurn : t)) : [...turns.slice(-29), next]);
    };
    moving.current = true;
    if (!retained) update(turn);
    // The visible text also feeds Stop, failed turns and the exit snapshot.
    receivedText.current = previous?.partial ?? "";
    stream(receivedText.current);
    if (!previous) edit("");
    if (turn.attached) setTemporary(true);
    let received = "";
    let frame = 0;
    setPending(true);
    fail(undefined);
    try {
      // Bound the entire turn including permission check, optional PDF handoff and final status.
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(assistantStreamMs + 15_000)]);
      // A collaborator can edit a note without a page turn or reconnect.
      const access = await inspect(target, AbortSignal.any([signal, AbortSignal.timeout(12_000)]), record);
      catalog = access;
      signal.throwIfAborted();
      if (!acceptAccess(source, access, previous ? undefined : turn.question)) {
        if (record) record.outcome = "contextChanged";
        return;
      }
      const { info, answer, used, componentError, scorePage, scoreIssue, attachmentPage } = await answerTurn(
        target,
        access,
        model,
        turn,
        history,
        signal,
        (text) => {
          if (active.current !== controller) return;
          if (capture) capture.record.firstTextMs ??= capture.elapsed();
          const offset = received.length;
          received += text;
          if (received.length > answerBuffer) throw Error("limit");
          if (retained) return;
          // A retry can replay the same opening and disconnect again. Keep the longer
          // text until the new stream diverges or extends it, comparing only this chunk.
          if (received.length <= receivedText.current.length && receivedText.current.startsWith(text, offset)) return;
          receivedText.current = received;
          if (!frame)
            frame = requestAnimationFrame(() => {
              frame = 0;
              if (active.current === controller) stream(received);
            });
        },
        balance,
        record,
      );
      if (record) {
        record.outcome = componentError ? "componentError" : "ok";
        if (!retained || !componentError) responseAnswer = answer;
        record.materialReads = used.length;
      }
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
        failed: componentError ? "componentError" : undefined,
        scorePage,
        scoreIssue,
        used: credits,
        bars: info.source === "xml" ? info.bars : null,
      });
    } catch (e) {
      if (controller.signal.aborted || active.current !== controller) return;
      if (e instanceof ContextChanged) {
        if (record) record.outcome = "contextChanged";
        // A successful probe never authorizes replay of the stale request.
        // Discard its evidence and return the input to the user for review.
        try {
          const access = await inspect(
            target,
            AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
          );
          if (active.current !== controller) return;
          if (!acceptAccess(source, access, previous ? undefined : turn.question)) return;
          update({ ...turn, failed: "incomplete" });
        } catch {
          if (active.current === controller) deny();
        }
        return;
      }
      const reason = failure(e);
      if (reason === "denied") {
        if (record) record.outcome = "denied";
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
      if (record) record.outcome = failed;
      update({ ...turn, partial: receivedText.current || undefined, failed });
      if (e instanceof QuotaError) balance(e.quota);
      else {
        balance(undefined);
        reconcile();
      }
    } finally {
      if (record && capture && props.user && catalog?.quality && catalog.vault === source.vault) {
        if (controller.signal.aborted) {
          const reason = controller.signal.reason;
          record.outcome = reason === "offline" || reason === "stopped" ? reason : "aborted";
        }
        prepareQuality(
          record,
          [
            props.fileName ?? "",
            ...[source, catalog].flatMap((a) =>
              [...a.materials, ...(a.notationFiles ?? []), ...(a.audioFiles ?? [])].map((m) => m.name),
            ),
          ],
          responseAnswer?.blocks.flatMap((b) => ("text" in b ? [b.text] : [])).join("\n") ?? received,
        );
        record.durationMs = capture.elapsed();
        void saveQuality(props.user, record, transcript.current, responseAnswer);
      }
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
          if (e.currentTarget.querySelector(":popover-open, dialog:modal")) {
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
          key={page}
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
                  {visibleModels(source).map((id) => (
                    <button
                      type="button"
                      key={id}
                      disabled={!source.models.includes(id)}
                      aria-pressed={id === model && !unavailable}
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
          {online && unavailable && !error && <small role="status">{t("assistant.modelChanged")}</small>}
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
                    data-turn={turn.id}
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
                            turn.notationId
                              ? file.id === turn.notationId
                              : source.notationFiles?.length === 1,
                          )?.name
                        }
                      />
                    )}
                    {turn.answer && (
                      <AnswerSurface
                        key={turn.failed ? "partial" : "complete"}
                        answer={turn.answer}
                        selection={turn.attached ? turn.image : undefined}
                        audioFiles={source.audioFiles}
                        path={path}
                        listening={reading}
                        audio={audio}
                        onDraft={(message) => {
                          if (reading && !pending && !dictating)
                            edit((draft) =>
                              [draft, message].filter(Boolean).join(" ").slice(0, questionLimit),
                            );
                        }}
                      />
                    )}
                    {(!turn.answer || turn.failed) && (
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
                              disabled={unavailable || !online || pending || loadingImage || dictating}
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
                    <textarea
                      ref={composer}
                      rows={1}
                      onKeyDown={(e) => {
                        if (
                          e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing ||
                          e.keyCode === 229 || window.matchMedia("(pointer: coarse)").matches
                        ) return;
                        e.preventDefault();
                        if (!pending) e.currentTarget.form?.requestSubmit();
                      }}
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
                          onMouseDown={(e) => e.preventDefault()}
                          disabled={unavailable || !online || loadingImage || !question.trim()}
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
