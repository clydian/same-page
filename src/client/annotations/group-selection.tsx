import { GripHorizontal } from "lucide-react";
import { useLayoutEffect, useRef, type PointerEventHandler, type RefObject } from "react";
import { useMessages } from "../../i18n";
import { annotationBounds, type ObjectTarget } from "./object-movement";

export function GroupSelection({ root, selection, pageHeight, disabled, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onLostPointerCapture }: {
  root: RefObject<HTMLDivElement | null>; selection: ObjectTarget[]; pageHeight: number; disabled: boolean;
  onPointerDown: PointerEventHandler<HTMLButtonElement>; onPointerMove: PointerEventHandler<HTMLButtonElement>;
  onPointerUp: PointerEventHandler<HTMLButtonElement>; onPointerCancel: PointerEventHandler<HTMLButtonElement>;
  onLostPointerCapture: PointerEventHandler<HTMLButtonElement>;
}) {
  const t = useMessages("reader");
  const region = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = root.current;
    const container = region.current;
    if (!element || !container) return;
    const page = element.getBoundingClientRect();
    if (!page.width || !page.height) return;
    const text = new Map([...element.querySelectorAll<HTMLElement>(".annotation-text[data-annotation-id]")]
      .map(note => [note.dataset.annotationId, note.getBoundingClientRect()]));
    const boxes = selection.map(({ id, payload }) => {
      const rect = text.get(id);
      return rect ? { left: (rect.left - page.left) / page.width, top: (rect.top - page.top) / page.height,
        right: (rect.right - page.left) / page.width, bottom: (rect.bottom - page.top) / page.height } : annotationBounds(payload);
    });
    const left = Math.min(...boxes.map(box => box.left));
    const top = Math.min(...boxes.map(box => box.top));
    const right = Math.max(...boxes.map(box => box.right));
    const bottom = Math.max(...boxes.map(box => box.bottom));
    const above = (1 - bottom) * pageHeight < 48;
    container.style.setProperty("--selection-left", `${left * 100}%`);
    container.style.setProperty("--selection-top", `${top * 100}%`);
    container.style.setProperty("--selection-width", `${(right - left) * 100}%`);
    container.style.setProperty("--selection-height", `${(bottom - top) * 100}%`);
    container.style.setProperty("--handle-left", `${(left + right) * 50}%`);
    container.style.setProperty("--handle-top", `calc(${(above ? top : bottom) * 100}% ${above ? "- 48px" : "+ 4px"})`);
  }, [pageHeight, root, selection]);
  return <div className="annotation-group-region" ref={region}>
    <div className="annotation-group-outline" aria-hidden="true" />
    <button type="button" aria-label={t("moveSelectedNotes")} className="annotation-group-handle" disabled={disabled}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel} onLostPointerCapture={onLostPointerCapture}>
      <GripHorizontal size={18} aria-hidden="true" />
    </button>
  </div>;
}
