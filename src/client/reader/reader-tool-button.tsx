import { useContext, useEffect, useEffectEvent, useRef, type ComponentProps } from "react";
import { Button, Tooltip, TooltipTrigger, TooltipContext, TooltipTriggerStateContext, useSlottedContext } from "react-aria-components";

type ReaderToolButtonProps = ComponentProps<typeof Button> & {
  "aria-label": string;
  hint?: string;
  belowPageCounter?: boolean;
  placement?: "bottom" | "left" | "right" | "top";
};

export function ReaderToolButton({ placement = "bottom", belowPageCounter, hint, ...props }: ReaderToolButtonProps) {
  // A straight path down from More avoids crossing Layers. Clear the page counter below them.
  return <TooltipTrigger delay={400}>
    <Button {...props} />
    <ReaderTooltip placement={placement} offset={belowPageCounter ? 72 : 8}>
      {hint ?? props["aria-label"]}
    </ReaderTooltip>
  </TooltipTrigger>;
}

function ReaderTooltip(props: ComponentProps<typeof Tooltip>) {
  const state = useContext(TooltipTriggerStateContext);
  const trigger = useSlottedContext(TooltipContext)?.triggerRef;
  const ref = useRef<HTMLDivElement>(null);
  const setHovered = useEffectEvent((hovered: boolean) => {
    if (hovered) state?.open(true);
    else state?.close();
  });
  const dismiss = useEffectEvent(() => state?.close(true));

  // Preserve React Aria hover across the gap without making the label a hit
  // target for taps, page turns or pen strokes on the score underneath.
  useEffect(() => {
    if (!state?.isOpen) return;
    const button = trigger?.current;
    if (!button) return;
    let hovered = false;
    const move = (event: PointerEvent) => {
      if (event.pointerType === "touch" || event.buttons || !ref.current) return;
      if (event.target instanceof Node && button.contains(event.target)) {
        hovered = false; // React Aria owns hover on the button itself.
        return;
      }
      const a = button.getBoundingClientRect();
      const b = ref.current.getBoundingClientRect();
      const inside = event.clientX >= Math.min(a.left, b.left) && event.clientX <= Math.max(a.right, b.right)
        && event.clientY >= Math.min(a.top, b.top) && event.clientY <= Math.max(a.bottom, b.bottom);
      if (inside === hovered) return;
      hovered = inside;
      setHovered(inside);
    };
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true, passive: true };
    window.addEventListener("pointermove", move, options);
    window.addEventListener("pointerdown", dismiss, options);
    window.addEventListener("blur", dismiss, { signal: controller.signal });
    document.documentElement.addEventListener("pointerleave", dismiss, { signal: controller.signal });
    return () => controller.abort();
  }, [state?.isOpen, trigger]);

  return <Tooltip {...props} ref={ref} className="practice-tooltip reader-tool-tooltip" />;
}
