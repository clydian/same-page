import { onCLS, onINP, onLCP, type Metric } from "web-vitals";

type Action = "metronome-first-pulse" | "page-turn-ready" | "ink-next-frame" | "reader-resume-frame";
const samples: { name: Action; duration: number }[] = [];
let vitals: Partial<Record<"LCP" | "INP" | "CLS", number>> = {};

// Keep only numeric values for this document. Never retain PerformanceEntries,
// which may contain URLs or references to the user's content.
export function observeVitals() {
  const report = ({ name, value }: Metric) => {
    if (name === "LCP" || name === "INP" || name === "CLS") vitals[name] = value;
  };
  window.addEventListener("pageshow", event => {
    if (event.persisted) vitals = {};
  });
  for (const observe of [onCLS, onINP, onLCP]) {
    try { observe(report, { reportAllChanges: true }); }
    catch { /* Unsupported metrics must not prevent startup. */ }
  }
}

export function recordAction(name: Action, start: number) {
  const duration = performance.now() - start;
  if (!Number.isFinite(duration) || duration < 0 || document.hidden) return;
  samples.push({ name, duration });
  if (samples.length > 100) samples.shift();
}

export function experienceSnapshot() {
  return { vitals: { ...vitals }, samples: samples.map(sample => ({ ...sample })) };
}
