import { expect, it, vi } from "vitest";
import { experienceSnapshot, observeVitals, recordAction } from "./experience";

vi.mock("web-vitals", () => ({
  onCLS: () => { throw new Error("unsupported"); },
  onINP: (report: (metric: object) => void) => {
    report({ name: "INP", value: 80, entries: [{ target: document.body }] });
  },
  onLCP: (report: (metric: object) => void) => {
    report({ name: "LCP", value: 350, entries: [{ url: "/private" }] });
  },
}));

it("isolates unsupported metrics and exposes only bounded, detached local measurements", () => {
  observeVitals();
  for (let i = 0; i < 102; i++) recordAction("page-turn-ready", performance.now());
  recordAction("ink-next-frame", NaN);
  const snapshot = experienceSnapshot();
  expect(snapshot.vitals).toEqual({ LCP: 350, INP: 80 });
  expect(snapshot.samples).toHaveLength(100);
  expect(snapshot.samples.every(sample => sample.name === "page-turn-ready" && sample.duration >= 0)).toBe(true);
  snapshot.samples[0].duration = -1;
  expect(experienceSnapshot().samples[0].duration).toBeGreaterThanOrEqual(0);
  window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  expect(experienceSnapshot().vitals).toEqual({});
});
