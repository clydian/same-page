import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useMessages } from "../../i18n";

type Point = { x: number; y: number };
function point(e: PointerEvent<HTMLCanvasElement>) {
  const r = e.currentTarget.getBoundingClientRect();
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
}

export function AssistantRegion({
  pdf,
  page,
  finish,
}: {
  pdf: PDFDocumentProxy;
  page: number;
  finish: (image?: string) => void;
}) {
  const t = useMessages("reader");
  const ref = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  const [error, fail] = useState(false);
  const [selection, set] = useState<[Point, Point]>();
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    void pdf
      .getPage(page)
      .then(async (sheet) => {
        if (signal.aborted) return;
        const canvas = ref.current!;
        const unit = sheet.getViewport({ scale: 1 });
        const viewport = sheet.getViewport({ scale: 2000 / Math.max(unit.width, unit.height) });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const task = sheet.render({ canvas, viewport, annotationMode: 0 });
        signal.addEventListener("abort", () => task.cancel(), { once: true });
        await task.promise;
        if (!signal.aborted) setReady(true);
      })
      .catch(() => {
        if (!signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [pdf, page]);
  const [a, b] = selection ?? [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ];
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y),
    w = Math.abs(a.x - b.x),
    h = Math.abs(a.y - b.y);
  // Expose the same crop rectangle to keyboard, switch and touch users.
  const valid = w + Number.EPSILON >= 0.03 && h + Number.EPSILON >= 0.03;
  const [left, top, right, bottom] = valid
    ? [x, y, x + w, y + h].map((v) => Math.round(v * 100))
    : [0, 0, 100, 100];
  const edges = [
    ["leftEdge", left, 0, right - 3],
    ["topEdge", top, 0, bottom - 3],
    ["rightEdge", right, left + 3, 100],
    ["bottomEdge", bottom, top + 3, 100],
  ] as const;
  function adjust(index: number, value: number) {
    const bounds = [left, top, right, bottom];
    bounds[index] = value;
    fail(false);
    set([
      { x: bounds[0] / 100, y: bounds[1] / 100 },
      { x: bounds[2] / 100, y: bounds[3] / 100 },
    ]);
  }
  function confirm() {
    const src = ref.current!,
      out = document.createElement("canvas");
    const width = w * src.width,
      height = h * src.height;
    const scale = Math.min(1, 1280 / Math.max(width, height));
    out.width = Math.round(width * scale);
    out.height = Math.round(height * scale);
    out
      .getContext("2d")!
      .drawImage(src, x * src.width, y * src.height, width, height, 0, 0, out.width, out.height);
    for (const quality of [0.88, 0.7, 0.45]) {
      const image = out.toDataURL("image/jpeg", quality);
      if (image.length <= 600000 && image.startsWith("data:image/jpeg;base64,")) return finish(image);
    }
    fail(true);
  }
  function drag(e: PointerEvent<HTMLCanvasElement>) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const end = point(e);
    set((prev) => prev && [prev[0], end]);
  }
  return (
    <>
      <div className="sa-row">
        <button onClick={() => finish()}>{t("cancel")}</button>
        <strong>{t("assistant.clip")}</strong>
        <button disabled={!ready || !valid} onClick={confirm}>
          {t("done")}
        </button>
      </div>
      <details
        className="sa-bounds"
        onToggle={(event) => {
          if (event.currentTarget.open && !valid)
            set([
              { x: 0, y: 0 },
              { x: 1, y: 1 },
            ]);
        }}
      >
        <summary>{t("assistant.adjustRegion")}</summary>
        <div>
          {edges.map(([label, value, min, max], index) => (
            <label key={label}>
              {t(`assistant.${label}`)} {value}%
              <input
                type="range"
                disabled={!ready}
                min={min}
                max={max}
                value={value}
                aria-label={t(`assistant.${label}`)}
                aria-valuetext={value + "%"}
                onChange={(e) => adjust(index, e.currentTarget.valueAsNumber)}
              />
            </label>
          ))}
        </div>
      </details>
      {error && <small role="alert">{t("assistant.error")}</small>}
      <div className="sa-sheet">
        <div>
          <canvas
            ref={ref}
            onPointerDown={(e) => {
              if (!ready || !e.isPrimary || e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              fail(false);
              set([point(e), point(e)]);
            }}
            onPointerMove={drag}
            onPointerUp={drag}
            onPointerCancel={() => set(undefined)}
          />
          {selection && (
            <span
              style={{ left: x * 100 + "%", top: y * 100 + "%", width: w * 100 + "%", height: h * 100 + "%" }}
            />
          )}
        </div>
      </div>
    </>
  );
}
