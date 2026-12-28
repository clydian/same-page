import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { useEffect, useRef, type PointerEvent } from "react";
import { Button } from "react-aria-components";
import { useMessages } from "../../i18n";

export function MaterialOrderControls({ name, index, count, disabled, move }: {
  name: string; index: number; count: number; disabled: boolean; move(from: number, to: number): void;
}) {
  const t = useMessages("library");
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), [disabled, index]);

  function begin(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || stop.current) return;
    const handle = event.currentTarget;
    const row = handle.closest("li")!;
    const rows = Array.from(row.parentElement!.children);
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
      rows[target].removeAttribute("data-drop");
      // The first/last center is reachable exactly at the clamped boundary.
      target = boxes.findIndex(box => center <= box.bottom);
      if (target < 0) target = count - 1;
      if (target !== index) rows[target].setAttribute("data-drop", target < index ? "before" : "after");
      row.style.transform = "translateY(" + (top - boxes[index].top) + "px)";
      frame = speed ? requestAnimationFrame(draw) : 0;
    }
    function lift() {
      dragging = true;
      row.setAttribute("data-dragging", "");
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
      row.style.transform = "";
      row.removeAttribute("data-dragging");
      rows[target].removeAttribute("data-drop");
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
  return <div className="material-reorder">
    <Button className="file-menu-button material-order-button" aria-label={t("materials.moveUp", { name })}
      isDisabled={disabled || !index} onPress={() => move(index, index - 1)}><ArrowUp size={17} aria-hidden="true" /></Button>
    <Button className="file-menu-button material-order-button" aria-label={t("materials.moveDown", { name })}
      isDisabled={disabled || index === count - 1} onPress={() => move(index, index + 1)}><ArrowDown size={17} aria-hidden="true" /></Button>
    <button type="button" className="file-menu-button material-grip" disabled={disabled}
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
      }}><GripVertical size={19} aria-hidden="true" /></button>
  </div>;
}
