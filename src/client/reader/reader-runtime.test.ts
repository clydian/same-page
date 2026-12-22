import { afterEach, describe, expect, it, vi } from "vitest";

import { scheduleReaderRuntimePreload } from "./reader-runtime";

const engine = vi.hoisted(() => ({
  GlobalWorkerOptions: { workerSrc: "" },
  PDFWorker: vi.fn(class {
    promise = Promise.resolve();
    destroy = vi.fn();
  }),
  getDocument: vi.fn(() => ({ promise: Promise.resolve({}), destroy: vi.fn() })),
}));
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => {
  return engine;
});

function download() {
  let resolve!: (bytes: ArrayBuffer) => void;
  const promise = new Promise<ArrayBuffer>(done => { resolve = done; });
  return { promise, resolve };
}

describe("reader runtime preparation", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("expires one unused library worker without ever opening a file", async () => {
    vi.useFakeTimers();
    const { prepareFirstPdfWorker } = await import("./pdf-document");
    prepareFirstPdfWorker();
    prepareFirstPdfWorker();
    await vi.dynamicImportSettled();
    expect(engine.PDFWorker).toHaveBeenCalledTimes(1);
    const worker = engine.PDFWorker.mock.instances[0];
    await vi.advanceTimersByTimeAsync(15_000);
    expect(worker.destroy).toHaveBeenCalledTimes(1);
    prepareFirstPdfWorker();
    await vi.dynamicImportSettled();
    expect(engine.PDFWorker).toHaveBeenCalledTimes(1);
    expect(engine.getDocument).not.toHaveBeenCalled();
  });

  it("overlaps concurrent downloads with one empty worker and hands it to only the first verified source", async () => {
    vi.useFakeTimers();
    const { loadPdfDocument } = await import("./pdf-document");
    const first = download();
    const second = download();
    const a = loadPdfDocument(() => first.promise, "a");
    await vi.dynamicImportSettled();
    const b = loadPdfDocument(() => second.promise, "b");
    await vi.dynamicImportSettled();
    expect(engine.PDFWorker).toHaveBeenCalledTimes(1);
    expect(engine.getDocument).not.toHaveBeenCalled();
    second.resolve(new ArrayBuffer(5));
    await b.promise;
    first.resolve(new ArrayBuffer(6));
    await a.promise;
    const [warm, cold] = engine.PDFWorker.mock.instances;
    expect(engine.getDocument).toHaveBeenNthCalledWith(1, expect.objectContaining({ worker: warm }));
    expect(engine.getDocument).toHaveBeenNthCalledWith(2, expect.objectContaining({ worker: cold }));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(warm.destroy).not.toHaveBeenCalled();
    await b.destroy();
    expect(warm.destroy).toHaveBeenCalledTimes(1);
    expect(cold.destroy).not.toHaveBeenCalled();
    await a.destroy();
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
