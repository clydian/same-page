import { useId } from 'react';
import { useMessages } from "../../i18n";
import { Button, Tooltip, TooltipTrigger } from 'react-aria-components';
import './notation-zoom.css';

export type NotationZoomProps = { scale: number; ready: boolean; onChange(value: number): void; defaultScale: number; minPercent?: number; maxPercent?: number; pinchHint?: boolean };

export function NotationZoom({ scale, ready, onChange, defaultScale, minPercent = 30, maxPercent = 120, pinchHint = true }: NotationZoomProps) {
  const t = useMessages("practice");
  const descriptionId = useId();
  const percent = Math.round(scale * 100);
  const reset = <Button className="practice-size-reset" aria-label={`${percent}% ${t("scoreSize")}`}
    aria-describedby={descriptionId}
    aria-live="polite" aria-atomic="true" isDisabled={!ready} onPress={() => onChange(defaultScale)}>{percent}%</Button>;
  return <div className="practice-notation-size" role="group" aria-label={t("reflowSize")} aria-description={pinchHint ? t("reflowSizingDetails") : undefined}>
    <Button className="practice-icon" aria-label={t("zoomOut")} aria-disabled={!ready || percent <= minPercent} onPress={() => { if (ready && percent > minPercent) onChange(Math.max(minPercent, percent - 10) / 100); }}>−</Button>
    <span hidden id={descriptionId}>{t("resetReflowSize", { percent, defaultPercent: Math.round(defaultScale * 100) })}</span>
    {pinchHint ? <TooltipTrigger>{reset}<Tooltip className="practice-tooltip" placement="bottom">{t("reflowSizingShort")}</Tooltip></TooltipTrigger> : reset}
    <Button className="practice-icon" aria-label={t("zoomIn")} aria-disabled={!ready || percent >= maxPercent} onPress={() => { if (ready && percent < maxPercent) onChange(Math.min(maxPercent, percent + 10) / 100); }}>+</Button>
  </div>;
}
