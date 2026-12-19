import { afterEach, describe, expect, it, vi } from "vitest";

import { scheduleReaderRuntimePreload } from "./reader-runtime";
import { preloadPdfEngine } from "./pdf-document";

const engine = vi.hoisted(() => ({ loaded: vi.fn(), PDFWorker: vi.fn(), getDocument: vi.fn() }));
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => {
  engine.loaded();
  return engine;
});

describe("reader runtime preparation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("warms up engine code without creating a worker or opening any score", async () => {
    preloadPdfEngine();
    await vi.waitFor(() => expect(engine.loaded).toHaveBeenCalled());
    expect(engine.PDFWorker).not.toHaveBeenCalled();
    expect(engine.getDocument).not.toHaveBeenCalled();
  });

  it("uses bounded idle preparation and can cancel it", async () => {
    vi.useFakeTimers();
    const prepare = vi.fn().mockResolvedValue(undefined);

    const cancel = scheduleReaderRuntimePreload(prepare);
    cancel();
    await vi.runAllTimersAsync();
    expect(prepare).not.toHaveBeenCalled();

    scheduleReaderRuntimePreload(prepare);
    await vi.runAllTimersAsync();
    expect(prepare).toHaveBeenCalledTimes(1);
  });
});
