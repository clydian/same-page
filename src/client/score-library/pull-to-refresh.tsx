import { FeedbackMessage } from "../components/feedback-message";
import { useFeedbackMessage } from "../components/use-feedback-message";
import { useMessages } from "../../i18n";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";

// Only a single downward touch starting at the document's top owns refresh.
// Ordinary scrolling, horizontal movement, multiple contacts and overlays do not.
export function PullToRefresh({ children, onRefresh, disabled = false }: {
  children: ReactNode; onRefresh(): void | Promise<unknown>; disabled?: boolean;
}) {
  const t = useMessages("library");
  const container = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLDivElement>(null);
  const [pull, setPull] = useState<"idle" | "pulling" | "ready">("idle");
  const [refreshing, setRefreshing] = useState(false);
  const feedback = useFeedbackMessage();
  const canStart = useEffectEvent(() => !disabled && !refreshing && !document.querySelector('[role="dialog"], [role="menu"]'));
  const refresh = useEffectEvent(async (signal: AbortSignal) => {
    setRefreshing(true); feedback.dismiss();
    try { await onRefresh(); }
    catch { if (!signal.aborted) feedback.setMessage(t("pullRefreshListFailed"), { duration: 8000 }); }
    finally { if (!signal.aborted) setRefreshing(false); }
  });
  useEffect(() => {
    const element = container.current!;
    const indicator = status.current!;
    const controller = new AbortController();
    let start: { x: number; y: number } | null = null;
    let phase: typeof pull = "idle";
    let interrupted = false;
    const update = (next: typeof pull) => {
      if (phase === next) return;
      phase = next;
      setPull(next);
    };
    const cancel = () => {
      start = null;
      element.style.transform = "";
      indicator.style.transform = "";
      indicator.style.opacity = "";
      update("idle");
    };
    const begin = (event: TouchEvent) => {
      if (event.touches.length !== 1) { interrupted = true; cancel(); return; }
      if (interrupted || window.scrollY > 0 || !canStart()) return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    };
    const move = (event: TouchEvent) => {
      if (!start) return;
      if (event.touches.length !== 1 || !canStart()) { interrupted = true; cancel(); return; }
      const dx = event.touches[0].clientX - start.x;
      const dy = event.touches[0].clientY - start.y;
      if (dy < 0 || Math.abs(dx) > Math.max(14, dy) || window.scrollY > 0) { cancel(); return; }
      if (dy < 10 && phase === "idle") return;
      if (!event.cancelable) { cancel(); return; }
      event.preventDefault();
      // Move the list and center the hint in the gap without resizing either.
      const pulled = Math.min(72, dy / 2);
      element.style.transform = `translateY(${pulled}px)`;
      indicator.style.transform = `translateY(calc(50% - ${pulled / 2}px))`;
      indicator.style.opacity = String(Math.min(1, pulled / 24));
      update(pulled >= 54 ? "ready" : "pulling");
    };
    const end = (event: TouchEvent) => {
      const ready = !interrupted && event.touches.length === 0 && phase === "ready" && canStart();
      interrupted = event.touches.length > 0;
      cancel();
      if (ready) void refresh(controller.signal);
    };
    const abort = (event: TouchEvent) => { interrupted = event.touches.length > 0; cancel(); };
    element.addEventListener("touchstart", begin, { passive: true });
    element.addEventListener("touchmove", move, { passive: false });
    element.addEventListener("touchend", end);
    element.addEventListener("touchcancel", abort);
    return () => {
      controller.abort();
      element.removeEventListener("touchstart", begin); element.removeEventListener("touchmove", move);
      element.removeEventListener("touchend", end); element.removeEventListener("touchcancel", abort);
    };
  }, []);
  return <div ref={container} className="pull-refresh-area">
    <div ref={status} className="pull-refresh-status" data-refreshing={refreshing || undefined} role="status">
      {(refreshing || pull !== "idle") && <><RefreshCw size={18} aria-hidden="true" /><span>{refreshing ? t("pullToRefreshRefreshingSheetMusicList") : pull === "ready" ? t("pullToRefreshReleaseRefresh") : t("pullToRefreshPullDownRefresh")}</span></>}
    </div>
    <FeedbackMessage feedback={feedback} />
    {children}
  </div>;
}
