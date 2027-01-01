import { type ReactNode, useRef, useState } from "react";
import { GripVertical, PanelBottom, PanelLeft, PanelRight, Move } from "lucide-react";
import { Menu, MenuItem, Popover } from "react-aria-components";
import { useMessages } from "../../i18n";
import { useInputVisibility } from "../platform/use-input-visibility";
import { fraction, type Point, type useAnnotationDock } from "./use-annotation-dock";

export function AnnotationDock({ placement, propertiesRef, children }: {
  placement: ReturnType<typeof useAnnotationDock>;
  propertiesRef(element: HTMLDivElement | null): void;
  children: ReactNode;
}) {
  const t = useMessages("reader");
  const bounds = useInputVisibility("overlay");
  const dock = useRef<HTMLDivElement>(null);
  const grip = useRef<HTMLButtonElement>(null);
  const { point, edge, wide, save } = placement;
  const [open, setOpen] = useState(false);
  const [drag, setDrag] = useState<Point>();
  const grab = useRef<{ start: Point; offset: Point } | null>(null);
  const moved = useRef(false);
  const position = drag ?? point;
  const side = wide && position && (position.x <= .05 ? "left" : position.x >= .95 ? "right" : undefined);
  const style = !edge && position ? {
    left: `${position.x * 100}%`, top: `${position.y * 100}%`,
    transform: `translate(${-position.x * 100}%, ${-position.y * 100}%)`,
  } : undefined;

  return <div ref={bounds} className="reader-tool-bounds annotation-dock-bounds" data-preview={drag && (side || (drag.y >= .95 ? "bottom" : undefined))}>
    <div ref={dock} className="annotation-dock" data-no-native-selection data-positioned={!!edge || !!position || undefined} style={style}>
      <button ref={grip} type="button" className="reader-tool-grip" aria-label={t(edge ? "floatToolbar" : "moveTool")}
        aria-haspopup="menu" aria-expanded={open}
        onKeyDown={event => {
          if (edge) return;
          const { x, y } = point ?? { x: .5, y: dock.current?.hasAttribute("data-above") ? 0 : 1 };
          const nextX = { ArrowLeft: x - .1, ArrowRight: x + .1 }[event.key];
          const nextY = { ArrowUp: y - .1, ArrowDown: y + .1, Home: 0, End: 1 }[event.key];
          if (nextX === undefined && nextY === undefined) return;
          event.preventDefault();
          save({ point: { x: fraction(nextX ?? x), y: fraction(nextY ?? y) } });
        }}
        onClick={event => {
          if (!event.detail || !moved.current) setOpen(true);
        }}
        onPointerDown={event => {
          moved.current = false;
          if (edge || !event.isPrimary || event.button !== 0 || !dock.current) return;
          const rect = dock.current.getBoundingClientRect();
          const start = { x: event.clientX, y: event.clientY };
          grab.current = { start, offset: { x: start.x - rect.left, y: start.y - rect.top } };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          if (!grab.current || !event.currentTarget.hasPointerCapture(event.pointerId) || !dock.current?.parentElement) return;
          const { start, offset } = grab.current;
          if (!moved.current && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 4) return;
          const area = dock.current.parentElement.getBoundingClientRect();
          const rect = dock.current.getBoundingClientRect();
          moved.current = true;
          setDrag({
            x: area.width > rect.width ? fraction((event.clientX - area.left - offset.x) / (area.width - rect.width)) : .5,
            y: area.height > rect.height ? fraction((event.clientY - area.top - offset.y) / (area.height - rect.height)) : 1,
          });
        }}
        onPointerUp={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId) && drag) save({ point: drag });
        }}
        onLostPointerCapture={() => { grab.current = null; setDrag(undefined); }}>
        <GripVertical size={20} aria-hidden="true" />
      </button>
      <Popover className="annotation-dock-menu" triggerRef={grip} isOpen={open} onOpenChange={setOpen} placement="top end" offset={6}>
        <Menu aria-label={t("noteTools")} onAction={id => {
          save({ point, edge: id === "left" || id === "right" ? id : edge ? undefined : "bottom" });
          setOpen(false);
        }}>
          {edge ? <MenuItem id="toggle"><Move size={18} />{t("floatToolbar")}</MenuItem>
            : <MenuItem id="toggle"><PanelBottom size={18} />{t("dockToolbar")}</MenuItem>}
          {!edge && side === "left" && <MenuItem id="left"><PanelLeft size={18} />{t("dockLeft")}</MenuItem>}
          {!edge && side === "right" && <MenuItem id="right"><PanelRight size={18} />{t("dockRight")}</MenuItem>}
        </Menu>
      </Popover>
      <div className="annotation-dock-tools" ref={propertiesRef}>{children}</div>
    </div>
  </div>;
}
