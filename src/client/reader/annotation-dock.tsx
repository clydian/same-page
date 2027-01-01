import { type ReactNode, useRef, useState } from "react";
import { Check, GripVertical, PanelBottom, PanelLeft, PanelRight, Move } from "lucide-react";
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
  const style = !edge && position ? {
    left: `${position.x * 100}%`, top: `${position.y * 100}%`,
    transform: `translate(${-position.x * 100}%, ${-position.y * 100}%)`,
  } : undefined;

  return <div ref={bounds} className="reader-tool-bounds annotation-dock-bounds">
    <div ref={dock} className="annotation-dock" data-no-native-selection data-positioned={!!edge || !!position || undefined} style={style}>
      <button ref={grip} type="button" className="reader-tool-grip" aria-label={t("moveTool")}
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
      <Popover className="annotation-dock-menu" triggerRef={grip} isOpen={open} onOpenChange={setOpen} placement={edge === "left" ? "right" : edge === "right" ? "left" : "top end"} offset={6}>
        <Menu aria-label={t("noteTools")} selectionMode="single" selectedKeys={edge ? [edge] : []} onAction={id => {
          save({ point, edge: id === "left" || id === "right" || id === "bottom" ? id : undefined });
          setOpen(false);
        }}>
          <MenuItem id="bottom">{edge === "bottom" ? <Check size={18} /> : <PanelBottom size={18} />}{t("dockToolbar")}</MenuItem>
          {wide && <MenuItem id="left">{edge === "left" ? <Check size={18} /> : <PanelLeft size={18} />}{t("dockLeft")}</MenuItem>}
          {wide && <MenuItem id="right">{edge === "right" ? <Check size={18} /> : <PanelRight size={18} />}{t("dockRight")}</MenuItem>}
          {edge && <MenuItem id="float"><Move size={18} />{t("floatToolbar")}</MenuItem>}
        </Menu>
      </Popover>
      <div className="annotation-dock-tools" ref={propertiesRef}>{children}</div>
    </div>
  </div>;
}
