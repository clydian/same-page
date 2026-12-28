import { GripVertical } from "lucide-react";
import { useEffect, useRef, type PointerEvent } from "react";
import { useMessages } from "../../i18n";

export function MaterialOrderControls({ name, index, count, selected, onSelect, disabled, move }: {
  selected: boolean; onSelect(index: number): void;
  name: string; index: number; count: number; disabled: boolean; move(from: number, to: number): void;
}) {
  const t = useMessages("library");
  const dragged = useRef(false);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), [disabled, index]);

  function begin(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || stop.current) return;
    dragged.current = false;
    const handle = event.currentTarget;
    const row = handle.closest("li")!;
    const rows = Array.from(row.parentElement!.querySelectorAll<HTMLElement>(":scope > li"));
    const pointer = event.pointerId;
    handle.setPointerCapture(pointer);
    const start = event.clientY;
    const initialScroll = window.scrollY;
    const boxes = rows.map(item => item.getBoundingClientRect());
    const offset = start - boxes[index].top;
    let y = start;
    let target = index;
    let frame = 0;
    let dragging = false;
    let lastFrame = 0;
    // Keep the DOM stable until drop so pointer capture survives in WebKit.
    function draw() {
      const edge = 96;
      const speed = Math.max(-1, Math.min(1, (y < edge ? y - edge : Math.max(0, y - innerHeight + edge)) / 60));
      const now = performance.now();
      if (speed) window.scrollBy(0, speed * Math.min(64, now - lastFrame));
      lastFrame = now;
      const desired = y - offset + window.scrollY - initialScroll;
      const top = Math.max(boxes[0].top, Math.min(desired, boxes[count - 1].bottom - boxes[index].height));
      const center = top + boxes[index].height / 2;
      const previous = target;
      target = boxes.findIndex(box => center <= box.bottom);
      if (target < 0) target = count - 1;
      // Leave a real gap at the destination without moving the captured node.
      if (previous !== target) {
        for (let i = Math.min(previous, target); i <= Math.max(previous, target); i++) {
          if (i === index) continue;
          const shift = i < index && i >= target ? 1 : i > index && i <= target ? -1 : 0;
          rows[i].style.transform = shift ? "translateY(" + shift * boxes[index].height + "px)" : "";
        }
      }
      row.style.transform = "translateY(" + (top - boxes[index].top) + "px)";
      frame = speed ? requestAnimationFrame(draw) : 0;
    }
    function lift() {
      dragging = true;
      dragged.current = true;
      row.setAttribute("data-dragging", "");
      lastFrame = performance.now();
      draw();
    }
    const timer = window.setTimeout(lift, 280);
    function track(e: globalThis.PointerEvent) {
      if (e.pointerId !== pointer) return;
      y = e.clientY;
      if (!dragging && Math.abs(y - start) > 4) {
        clearTimeout(timer);
        lift();
      } else if (dragging && !frame) frame = requestAnimationFrame(draw);
    }
    function end(e: globalThis.PointerEvent) {
      if (e.pointerId !== pointer) return;
      const drop = dragging && e.type === "pointerup";
      if (drop) {
        y = e.clientY;
        cancelAnimationFrame(frame);
        draw();
      }
      cleanup();
      if (drop) move(index, target);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") cleanup();
    }
    function cleanup() {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      row.removeAttribute("data-dragging");
      for (let i = Math.min(index, target); i <= Math.max(index, target); i++) rows[i].style.transform = "";
      handle.removeEventListener("pointermove", track);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      handle.removeEventListener("lostpointercapture", end);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", cleanup);
      stop.current = null;
    }
    stop.current = cleanup;
    handle.addEventListener("pointermove", track);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
    handle.addEventListener("lostpointercapture", end);
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", cleanup);
  }
  return <button type="button" className="file-menu-button material-grip" disabled={disabled}
    aria-pressed={selected} onClick={event => {
      if (!dragged.current || event.detail === 0) onSelect(index);
    }}
    aria-label={t("materials.dragOrder", { name, position: index + 1, count })}
    aria-keyshortcuts="ArrowUp ArrowDown Home End" onPointerDown={begin} onContextMenu={event => event.preventDefault()}
    onKeyDown={event => {
      const to = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: count - 1 }[event.key];
      if (to === undefined || stop.current) return;
      event.preventDefault();
      const handle = event.currentTarget;
      move(index, to);
      requestAnimationFrame(() => {
        handle.focus({ preventScroll: true });
        handle.scrollIntoView({ block: "nearest" });
      });
    }}><GripVertical size={19} aria-hidden="true" /></button>;
}
