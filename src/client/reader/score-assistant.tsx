import { useEffect, useRef, useState } from "react";
import { ArrowUp, X } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useMessages } from "../../i18n";
import {
  probe,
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

export default function ScoreAssistant(
  props: Source & { title: string; onClose: () => void; onPractice: () => void },
) {
  const { pdf, version, path, page, onClose } = props;
  const t = useMessages("reader");
  const [source, setSource] = useState<ReturnType<typeof probe.parse>>();
  const [position, move] = useState(50);
  const [image, setImage] = useState("");
  const [selected, pick] = useState<Material[]>([]);
  const [includeScore, include] = useState(false);
  const withScore = !selected.length || includeScore;
  const attachment = selected.find((m) => m.kind === "pdf");
  const [attachmentPage, turn] = useState("1");
  const [preview, display] = useState("");
  const [previewError, previewFail] = useState(false);
  useEffect(() => {
    if (!attachment) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const task = loadPdfDocument(async (signal) => {
        const res = await fetch(
          path +
            "/attachments/" +
            encodeURIComponent(attachment.id) +
            "/file?revision=" +
            attachment.revision,
          { signal, redirect: "error", cache: "no-store" },
        );
        if (!res.ok || res.headers.get("X-Attachment-Revision") !== String(attachment.revision))
          throw Error("denied");
        return res.arrayBuffer();
      });
      controller.signal.addEventListener("abort", () => void task.destroy(), { once: true });
      try {
        const { document } = await task.promise;
        const url = await crop(document, Number(attachmentPage), null, controller.signal);
        if (!controller.signal.aborted) display(url);
      } catch {
        if (!controller.signal.aborted) previewFail(true);
      } finally {
        await task.destroy();
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [path, attachment, attachmentPage]);
  const [measures, select] = useState("");
  const [question, edit] = useState("");
  const [result, show] = useState<{ question: string; answer: Answer; bars: Bars | null; used: number[] }>();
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
        setSource(probe.parse(data));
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
    if (!withScore || source?.source !== "pdf") return;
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
  }, [pdf, page, position, source, withScore]);
  const xml = source?.source === "xml";
  const numbers = measures
    .trim()
    .split(/[,，\s]+/)
    .filter(Boolean);
  async function submit() {
    if (!source || active.current || !question.trim()) return;
    const materials: Choice[] = selected.map(({ id, kind, revision }) => ({
      id,
      kind,
      revision,
      ...(kind === "pdf" ? { page: Number(attachmentPage), image: preview } : {}),
    }));
    const payload = {
      measures: withScore && xml && numbers.length ? numbers : undefined,
      image: withScore && !xml ? image : undefined,
      materials,
    };
    if ((payload.image?.length ?? 0) + preview.length > 600000) {
      fail("limit");
      return;
    }
    if (
      !selection.safeParse({ version, page, question, ...payload }).success ||
      (withScore && xml && new Set(numbers).size !== numbers.length)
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
      const { info, answer, used } = reply.parse(await request(props, signal, { ...payload, question }));
      signal.throwIfAborted();
      if (info.source !== (withScore ? source.source : "materials")) throw Error("denied");
      show({ question, answer, used, bars: info.source === "xml" ? info.bars : null });
      edit("");
    } catch (e) {
      if (controller.signal.aborted) return;
      if (xml && e instanceof Error && e.message === "parse") {
        setSource({ source: "pdf", reason: "parse", materials: source.materials });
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
    if (m.kind === "pdf") {
      display("");
      turn("1");
      previewFail(false);
    }
    const next = checked ? [...selected, m] : selected.filter((x) => x.id !== m.id);
    if (!next.length) include(false);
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
                {t("assistant.materials")} · {selected.length}/3
              </summary>
              <small>{t("assistant.scope")}</small>
              {source.materials.map((m) => {
                const checked = selected.some((x) => x.id === m.id);
                return (
                  <label key={m.id}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={
                        pending || (!checked && (selected.length === 3 || (!!attachment && m.kind === "pdf")))
                      }
                      onChange={(e) => toggle(m, e.target.checked)}
                    />
                    {label(m)}
                  </label>
                );
              })}
            </details>
          )}
          {selected.length > 0 && (
            <div className="sa-chosen">
              {selected.map((m) => (
                <span key={m.id}>{label(m)}</span>
              ))}
              {attachment && (
                <label>
                  {t("assistant.pdfPage")}
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    value={attachmentPage}
                    disabled={pending}
                    onChange={(e) => {
                      display("");
                      previewFail(false);
                      turn(e.target.value);
                      clear();
                    }}
                  />
                  {previewError && <small role="alert">{t("assistant.error")}</small>}
                  {preview && <img src={preview} alt={attachment.name} />}
                </label>
              )}
              <label>
                <input
                  type="checkbox"
                  disabled={pending}
                  checked={includeScore}
                  onChange={(e) => {
                    include(e.target.checked);
                    clear();
                  }}
                />
                {t("assistant.include")}
              </label>
            </div>
          )}
          {withScore &&
            (xml ? (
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
            ))}
          {result && (
            <section aria-live="polite">
              <p ref={responseStart} className="sa-user">{result.question}</p>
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
                                pageNumber: m.kind === "pdf" ? Number(attachmentPage) : page,
                              })}
                        </div>
                      )
                    );
                  })}
                </div>
              )}
            </section>
          )}
          <small className="sa-privacy">{t("assistant.privacy")}</small>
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
                value={question}
                maxLength={400}
                onChange={(e) => edit(e.target.value)}
              />
              <button
                className="sa-primary"
                disabled={
                  !question.trim() ||
                  (!!attachment && !preview) ||
                  (withScore && (xml ? !numbers.length : !image))
                }
                aria-label={t("assistant.submit")}
              >
                <ArrowUp size={18} />
              </button>
            </form>
          )}
        </>
      )}
    </aside>
  );
}
