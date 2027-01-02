import { useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { useExitLayer } from "../navigation/navigation-context";
import "./position-handle.css";

// Like the annotation dock, ignore touch jitter and the click following a drag.
export function usePositionHandle(active: boolean) {
  const menu = useRef<HTMLDivElement>(null);
  const start = useRef({ x: 0, y: 0, moved: false });
  const [open, setOpen] = useState(false);
  const close = () => menu.current?.hidePopover();
  useExitLayer(active && open, "overlay", () => { close(); return true; });

  function begin(event: PointerEvent) {
    start.current = { x: event.clientX, y: event.clientY, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function dragging(event: PointerEvent) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return false;
    const point = start.current;
    if (Math.hypot(event.clientX - point.x, event.clientY - point.y) >= 4) point.moved = true;
    return point.moved;
  }
  function activate(event: MouseEvent) {
    if (!menu.current || (event.detail && start.current.moved)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    // Keep the controls still while their trigger moves, leaving room for a second tap.
    menu.current.dataset.side = rect.top + rect.height / 2 < innerHeight / 2 ? "bottom" : "top";
    menu.current.showPopover();
    Array.from(menu.current.querySelectorAll("input")).find(input => input.offsetWidth)?.focus({ preventScroll: true });
  }
  return {
    begin, dragging, close,
    trigger: { "aria-haspopup": "dialog" as const, "aria-expanded": active && open, onClick: activate },
    popover: { ref: menu, className: "position-controls", popover: "auto" as const, role: "dialog",
      onToggle: () => setOpen(!!menu.current?.matches(":popover-open")) },
  };
}
