import { useEffect, useRef, useState } from "react";
import { ArrowUp, X } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useMessages } from "../../i18n";
import { probe, reply, selection, type Answer, type Bars } from "../../shared/score-assistant";
import { useExitLayer } from "../navigation/navigation-context";
import { AnswerSurface } from "./assistant-surface";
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

async function crop(pdf: PDFDocumentProxy, page: number, position: number, signal: AbortSignal) {
  const sheet = await pdf.getPage(page);
  signal.throwIfAborted();
  const unit = sheet.getViewport({ scale: 1 });
  const viewport = sheet.getViewport({ scale: Math.min(1280 / unit.width, 1500 / unit.height) });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height / 3);
  const task = sheet.render({
    canvas,
    viewport,
    annotationMode: 0,
    transform: [1, 0, 0, 1, 0, (-(viewport.height - canvas.height) * position) / 100],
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
  const [measures, select] = useState("");
  const [question, edit] = useState("");
  const [result, show] = useState<{ question: string; answer: Answer; bars: Bars | null }>();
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
    if (!source || active.current || !question.trim()) return;
    const payload = { measures: numbers.length ? numbers : undefined, image: xml ? undefined : image };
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
      const { info, answer } = reply.parse(await request(props, signal, { ...payload, question }));
      signal.throwIfAborted();
      if (info.source !== source.source) throw Error("denied");
      show({ question, answer, bars: info.source === "xml" ? info.bars : null });
      edit("");
    } catch (e) {
      if (controller.signal.aborted) return;
      if (xml && e instanceof Error && e.message === "parse") {
        setSource({ source: "pdf", reason: "parse" });
      } else fail(failure(e));
    } finally {
      active.current = null;
      setPending(false);
    }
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
              <p className="sa-user">{result.question}</p>
              <AnswerSurface answer={result.answer} bars={result.bars} onPractice={props.onPractice} />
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
                disabled={!question.trim() || (xml ? !numbers.length : !image)}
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
