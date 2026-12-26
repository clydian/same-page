import type { ComponentProps, RefObject } from "react";
import { Button, Tooltip, TooltipTrigger } from "react-aria-components";

type ReaderToolButtonProps = ComponentProps<typeof Button> & {
  "aria-label": string;
  hint?: string;
  actionGroup?: RefObject<HTMLDivElement | null>;
  placement?: "bottom" | "left" | "right" | "top";
};

export function ReaderToolButton({ placement = "bottom", actionGroup, hint, ...props }: ReaderToolButtonProps) {
  // Keep the page counter below the rightmost actions clear.
  const position = actionGroup
    ? { triggerRef: actionGroup, placement: "bottom right" as const, crossOffset: -116 }
    : { placement };
  return <TooltipTrigger delay={400} closeDelay={0}>
    <Button {...props} />
    <Tooltip className="practice-tooltip reader-tool-tooltip" {...position} offset={8}>
      {hint ?? props["aria-label"]}
    </Tooltip>
  </TooltipTrigger>;
}
