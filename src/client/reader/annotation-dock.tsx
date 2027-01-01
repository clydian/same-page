import { type ReactNode, useRef, useState } from "react";
import { GripVertical } from "lucide-react";
import { useMessages } from "../../i18n";
import { useInputVisibility } from "../platform/use-input-visibility";

function readPosition(key: string) {
  try {
    const value = localStorage.getItem(key);
    if (value && Number(value) >= 0 && Number(value) <= 1) return Number(value);
  } catch { /* Storage may be unavailable. */ }
  return null;
}

export function AnnotationDock({ owner, propertiesRef, children }: {
  owner: string;
  propertiesRef(element: HTMLDivElement | null): void;
  children: ReactNode;
}) {
  const t = useMessages("reader");
  const bounds = useInputVisibility("overlay");
  const dock = useRef<HTMLDivElement>(null);
  const key = `note-toolbar-position:${owner}`;
  const [position, setPosition] = useState(() => readPosition(key));
  const grab = useRef<{ start: number; offset: number; previous: number | null } | null>(null);
  const moved = useRef(false);
  const save = (y: number) => {
    setPosition(y);
    try { localStorage.setItem(key, String(y)); } catch { /* Keep the in-memory position. */ }
  };
  // As in ReaderToolPanel, store a fraction of the travel left after layout.
  const current = () => position ?? (dock.current?.hasAttribute("data-above") ? 0 : 1);
  return <div ref={bounds} className="reader-tool-bounds annotation-dock-bounds">
    <div ref={dock} className="annotation-dock" data-no-native-selection data-positioned={position != null || undefined}
      style={position == null ? undefined : { top: `${position * 100}%`, transform: `translateY(${-position * 100}%)` }}>
      <button type="button" className="reader-tool-grip" aria-label={t("moveToolVertically")}
        onKeyDown={event => {
          const next = { ArrowUp: current() - .1, ArrowDown: current() + .1, Home: 0, End: 1 }[event.key];
          if (next === undefined) return;
          event.preventDefault();
          save(Math.min(1, Math.max(0, next)));
        }}
        onClick={event => {
          if (!event.detail || !moved.current) save(current() > .5 ? 0 : 1);
        }}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0 || !dock.current) return;
          moved.current = false;
          grab.current = { start: event.clientY, offset: event.clientY - dock.current.getBoundingClientRect().top, previous: position };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const drag = grab.current;
          if (!drag || !event.currentTarget.hasPointerCapture(event.pointerId) || !dock.current?.parentElement) return;
          if (!moved.current && Math.abs(event.clientY - drag.start) < 4) return;
          const area = dock.current.parentElement.getBoundingClientRect();
          const travel = area.height - dock.current.getBoundingClientRect().height;
          if (travel <= 0) return;
          moved.current = true;
          setPosition(Math.min(1, Math.max(0, (event.clientY - area.top - drag.offset) / travel)));
        }}
        onPointerUp={event => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          grab.current = null;
          if (moved.current && position != null) save(position);
        }}
        onLostPointerCapture={() => {
          if (grab.current) setPosition(grab.current.previous);
          grab.current = null;
        }}><GripVertical size={20} aria-hidden="true" /></button>
      <div className="annotation-dock-tools" ref={propertiesRef}>{children}</div>
    </div>
  </div>;
}
