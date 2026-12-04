import { Minus, Plus, Scan } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useMessages } from "../../i18n";

type Point = { x: number; y: number };
type View = Point & { scale: number };
type TrackpadGesture = Event & { scale: number; clientX?: number; clientY?: number };
const fit: View = { x: 0, y: 0, scale: 1 };
const maxScale = 5;
const panKeys: Record<string, Point> = {
  ArrowLeft: { x: 48, y: 0 }, ArrowRight: { x: -48, y: 0 },
  ArrowUp: { x: 0, y: 48 }, ArrowDown: { x: 0, y: -48 },
};
const span = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function MaterialImagePreview({ url, name, fullscreen, openLabel, onOpen, onError }: {
  url: string; name: string; fullscreen: boolean; openLabel: string; onOpen(): void; onError(): void;
}) {
  const t = useMessages("reader");
  const stage = useRef<HTMLDivElement>(null);
  const photo = useRef<HTMLImageElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const suppressTap = useRef(false);
  const current = useRef(fit);
  const [view, setView] = useState(fit);

  const apply = useCallback((next: View) => {
    const area = stage.current;
    const image = photo.current;
    if (!area || !image?.naturalWidth) return;
    const { clientWidth: width, clientHeight: height } = area;
    const ratio = Math.min(width / image.naturalWidth, height / image.naturalHeight) * next.scale;
    const limits = { x: Math.max(0, (image.naturalWidth * ratio - width) / 2), y: Math.max(0, (image.naturalHeight * ratio - height) / 2) };
    const bounded = {
      scale: next.scale,
      x: Math.max(-limits.x, Math.min(limits.x, next.x)),
      y: Math.max(-limits.y, Math.min(limits.y, next.y)),
    };
    current.current = bounded;
    setView(bounded);
  }, []);

  const adjust = useCallback((targetScale: number, from?: Point, to = from) => {
    const rect = stage.current?.getBoundingClientRect();
    if (!rect) return;
    const old = current.current;
    const scale = Math.max(1, Math.min(maxScale, targetScale));
    const ratio = scale / old.scale;
    const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const anchor = from ?? center;
    const destination = to ?? anchor;
    apply({
      scale,
      x: destination.x - center.x - (anchor.x - center.x - old.x) * ratio,
      y: destination.y - center.y - (anchor.y - center.y - old.y) * ratio,
    });
  }, [apply]);

  useEffect(() => {
    const area = stage.current;
    if (!area) return;
    const observer = new ResizeObserver(() => apply(current.current));
    observer.observe(area);

    let gestureScale: number | null = null;
    // Browser trackpad-zoom events are distinct from touchscreen pointers.
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      if (gestureScale === null) {
        const point = { x: event.clientX, y: event.clientY };
        adjust(current.current.scale * Math.exp(-event.deltaY * .005), point);
      }
    };
    const gestureStart = (event: Event) => {
      event.preventDefault();
      gestureScale = current.current.scale;
    };
    const gestureChange = (event: Event) => {
      event.preventDefault();
      const { scale, clientX, clientY } = event as TrackpadGesture;
      if (gestureScale === null || pointers.current.size > 0 || !Number.isFinite(scale) || scale <= 0) return;
      const point = typeof clientX === "number" && typeof clientY === "number" ? { x: clientX, y: clientY } : undefined;
      adjust(gestureScale * scale, point);
    };
    const gestureEnd = (event: Event) => { event.preventDefault(); gestureScale = null; };
    area.addEventListener("wheel", wheel, { passive: false });
    area.addEventListener("gesturestart", gestureStart, { passive: false });
    area.addEventListener("gesturechange", gestureChange, { passive: false });
    area.addEventListener("gestureend", gestureEnd, { passive: false });
    return () => {
      observer.disconnect();
      area.removeEventListener("wheel", wheel);
      area.removeEventListener("gesturestart", gestureStart);
      area.removeEventListener("gesturechange", gestureChange);
      area.removeEventListener("gestureend", gestureEnd);
    };
  }, [adjust, apply]);

  function start(event: PointerEvent<HTMLDivElement>) {
    const active = pointers.current;
    if (event.button !== 0 || active.size === 2) return;
    suppressTap.current = active.size !== 0;
    active.set(event.pointerId, { x: event.clientX, y: event.clientY });
    // Capture on the original target so a clean tap still activates the button.
    if (event.target instanceof Element) {
      try { event.target.setPointerCapture(event.pointerId); } catch { /* The pointer may have been retired by the browser. */ }
    }
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const active = pointers.current;
    const previous = active.get(event.pointerId);
    if (!previous) return;
    const next = { x: event.clientX, y: event.clientY };
    if (active.size === 1 && !suppressTap.current && span(previous, next) < 6) return;
    active.set(event.pointerId, next);
    suppressTap.current = true;
    const other = Array.from(active).find(([id]) => id !== event.pointerId)?.[1];
    if (!other) {
      adjust(current.current.scale, previous, next);
    } else {
      const distance = span(previous, other);
      if (distance > 0) adjust(current.current.scale * span(next, other) / distance, middle(previous, other), middle(next, other));
    }
  }

  function panWithKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || current.current.scale === 1) return;
    const delta = panKeys[event.key];
    if (!delta) return;
    event.preventDefault();
    const old = current.current;
    apply({ ...old, x: old.x + delta.x, y: old.y + delta.y });
  }

  const image = <img ref={photo} src={url} alt={name} draggable={false} onError={onError}
    style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }} />;

  return <div className="material-file-image">
    <div ref={stage} className="material-image-viewport" data-zoomed={view.scale > 1 || undefined}
      tabIndex={fullscreen ? 0 : undefined} role={fullscreen ? "region" : undefined} aria-label={fullscreen ? name : undefined}
      onPointerDown={start} onPointerMove={move} onPointerUp={event => { pointers.current.delete(event.pointerId); }}
      onLostPointerCapture={event => { pointers.current.delete(event.pointerId); }}
      onPointerCancel={event => { if (pointers.current.delete(event.pointerId)) suppressTap.current = true; }}
      onKeyDown={panWithKeys}>
      {fullscreen ? image : <button className="material-image-open" type="button" aria-label={`${openLabel} ${name}`}
        onClick={event => { if (event.detail === 0 || !suppressTap.current) onOpen(); }}>{image}</button>}
    </div>
    {fullscreen && <div className="material-image-controls">
      <button type="button" className="icon-button" aria-label={t("zoomOut")} title={t("zoomOut")} disabled={view.scale <= 1}
        onClick={() => adjust(current.current.scale / 1.5)}><Minus size={20} aria-hidden="true" /></button>
      <button type="button" className="icon-button" aria-label={t("fitToPage")} title={t("fitToPage")}
        onClick={() => apply(fit)}><Scan size={20} aria-hidden="true" /></button>
      <button type="button" className="icon-button" aria-label={t("enlarge")} title={t("enlarge")} disabled={view.scale >= maxScale}
        onClick={() => adjust(current.current.scale * 1.5)}><Plus size={20} aria-hidden="true" /></button>
    </div>}
  </div>;
}
