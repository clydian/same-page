import { useEffect, useRef, useState } from "react";
import { ArrowUp, X } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useMessages } from "../../i18n";
import {
  probe,
  sourceCall,
  reply,
  selection,
  type Answer,
  type Bars,
  type Material,
  type Choice,
} from "../../shared/score-assistant";
import { useExitLayer } from "../navigation/navigation-context";
import { AnswerSurface } from "./assistant-surface";
import { loadPdfDocument } from "./pdf-document";
import { Dictation } from "./assistant-dictation";
import "./score-assistant.css";

type Source = { pdf: PDFDocumentProxy; page: number; version: string; path: string };
type Failure = "denied" | "limit" | "error" | "invalid" | "off";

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

export default function ScoreAssistant(
  props: Source & { title: string; onClose: () => void; onPractice: () => void },
) {
  const { pdf, version, path, page, onClose } = props;
  const t = useMessages("reader");
  const [source, setSource] = useState<ReturnType<typeof probe.parse>>();
  const [position, move] = useState(50);
  const [image, setImage] = useState("");
  const [selected, pick] = useState<Material[]>([]);
  const [measures, select] = useState("");
  const [dictating, setDictating] = useState(false);
  const [question, edit] = useState("");
  const [result, show] = useState<{
    question: string;
    answer: Answer;
    bars: Bars | null;
    used: number[];
    attachmentPage: number | null;
  }>();
  const responseStart = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    responseStart.current?.scrollIntoView({ block: "nearest" });
  }, [result]);
  const [error, fail] = useState<Failure>();
  const [pending, setPending] = useState(false);
  const active = useRef<AbortController | null>(null);
  useExitLayer(true, "overlay", () => {
    onClose();
    return true;
  });
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    void request({ pdf, version, path, page }, signal)
      .then((data) => {
        signal.throwIfAborted();
        const current = probe.parse(data);
        setSource(current);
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
  const numbers = measures
    .trim()
    .split(/[,，\s]+/)
    .filter(Boolean);
  async function submit() {
    if (dictating || !source || active.current || !question.trim()) return;
    const materials: Choice[] = selected.map(({ id, kind, revision }) => ({
      id,
      kind,
      revision,
    }));
    const payload = {
      measures: xml && numbers.length ? numbers : undefined,
      image: !xml ? image : undefined,
      materials,
    };
    if (
      !selection.safeParse({ version, page, question, ...payload }).success ||
      (xml && new Set(numbers).size !== numbers.length)
    ) {
      fail("invalid");
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    fail(undefined);
    show(undefined);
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
      const { info, answer, used } = reply.parse(data);
      signal.throwIfAborted();
      if (info.source !== (payload.measures || payload.image ? source.source : "materials"))
        throw Error("denied");
      show({ question, answer, used, attachmentPage, bars: info.source === "xml" ? info.bars : null });
      edit("");
    } catch (e) {
      if (controller.signal.aborted) return;
      if (xml && e instanceof Error && e.message === "parse") {
        setSource({
          source: "pdf",
          reason: "parse",
          materials: source.materials,
          dictation: source.dictation,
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
    show(undefined);
    fail(undefined);
  }
  function toggle(m: Material, checked: boolean) {
    clear();
    const next = checked ? [...selected, m] : selected.filter((x) => x.id !== m.id);
    pick(next);
  }
  return (
    <aside
      className="score-assistant"
      role="dialog"
      aria-label={t("assistant.title")}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="sa-row">
        <strong>{t("assistant.title")}</strong>
        <button aria-label={t("close")} onClick={onClose}>
          <X size={19} />
        </button>
      </div>
      <div className="sa-meta">
        {props.title} · {t("pageNumber", { pageNumber: page })}
      </div>
      {error && <p role="alert">{t(`assistant.${error}`)}</p>}
      {source && error !== "denied" && error !== "off" && (
        <>
          {source.materials.length > 0 && (
            <details className="sa-materials">
              <summary>
                {t("assistant.materials")} · {selected.length}
              </summary>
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
            </details>
          )}
          {xml ? (
            <label className="sa-selection">
              {"MusicXML"} · {t("assistant.numbers")}
              <input
                disabled={pending}
                value={measures}
                maxLength={28}
                placeholder="12, 13"
                onChange={(e) => {
                  select(e.target.value);
                  show(undefined);
                  fail(undefined);
                }}
              />
            </label>
          ) : (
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
                    show(undefined);
                    fail(undefined);
                  }}
                />
              </label>
              {image && <img src={image} alt={t("assistant.region")} />}
            </>
          )}
          {result && (
            <section aria-live="polite">
              <p ref={responseStart} className="sa-user">
                {result.question}
              </p>
              <AnswerSurface answer={result.answer} bars={result.bars} onPractice={props.onPractice} />
              {result.used.length > 0 && (
                <div className="sa-used">
                  <b>{t("assistant.used")}</b>
                  {result.used.map((i) => {
                    const m = selected[i];
                    return (
                      m && (
                        <div key={i}>
                          [{i + 1}] {label(m)}
                          {m.kind !== "markdown" &&
                            " · " +
                              t("pageNumber", {
                                pageNumber: m.kind === "pdf" ? (result.attachmentPage ?? 1) : page,
                              })}
                        </div>
                      )
                    );
                  })}
                </div>
              )}
            </section>
          )}
          <small className="sa-privacy">
            {t("assistant.privacy")} {source.dictation && t("assistant.voiceNotice")}
          </small>
          {pending ? (
            <button className="sa-primary" onClick={() => active.current?.abort()}>
              {t("cancel")}
            </button>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <input
                aria-label={t("assistant.submit")}
                placeholder={t("assistant.submit")}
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
              {!dictating && (
                <button
                  className="sa-primary"
                  disabled={!question.trim() || (xml ? !numbers.length && !selected.length : !image)}
                  aria-label={t("assistant.submit")}
                >
                  <ArrowUp size={18} />
                </button>
              )}
            </form>
          )}
        </>
      )}
    </aside>
  );
}
