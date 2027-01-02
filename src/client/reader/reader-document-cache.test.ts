import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { authenticatedLocalOwnerKey } from "../platform/local-workspace";
import { loadPdfDocument } from "./pdf-document";
import {
  acquireReaderDocument,
  activateReaderDocumentOwner,
  clearReaderDocumentCache,
  confirmReaderDocumentVersion,
  invalidateReaderDocument,
} from "./reader-document-cache";

vi.mock("./pdf-document", () => ({ loadPdfDocument: vi.fn() }));

describe("reader document cache", () => {
  const ownerA = authenticatedLocalOwnerKey("a");
  const ownerB = authenticatedLocalOwnerKey("b");
  const destroy = vi.fn().mockResolvedValue(undefined);
  const document = { numPages: 1 };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(loadPdfDocument).mockImplementation((_source, versionId) => ({
      promise: Promise.resolve({ document, versionId: versionId ?? "version-1" }),
      destroy,
    } as never));
  });

  afterEach(() => {
    clearReaderDocumentCache();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  const score = { ownerKey: ownerA, choirId: "choir", scoreId: "score", sourceKind: "cloud" as const };
  const options = { ...score, source: "/score.pdf" };

  it("retires a replaced or revoked PDF only after its last distinct reader leaves", async () => {
    const order = fc.array(fc.integer({ min: 0, max: 3 }), { maxLength: 10 });
    await fc.assert(fc.asyncProperty(order, fc.boolean(), async (releases, revoked) => {
      clearReaderDocumentCache();
      vi.clearAllMocks();
      const destroyOld = vi.fn().mockResolvedValue(undefined);
      vi.mocked(loadPdfDocument).mockReturnValueOnce({
        promise: Promise.resolve({ document, versionId: "v1" }), destroy: destroyOld,
      } as never);
      const readers = Array.from({ length: 4 }, () => acquireReaderDocument({ ...options, versionId: "v1" }));
      await Promise.all(readers.map(reader => reader.promise));
      expect(loadPdfDocument).toHaveBeenCalledTimes(1);
      if (revoked) invalidateReaderDocument(score);
      const next = acquireReaderDocument({ ...options, versionId: revoked ? "v1" : "v2" });
      await next.promise;
      expect(loadPdfDocument).toHaveBeenCalledTimes(2);
      expect(destroyOld).not.toHaveBeenCalled();

      // A retry cannot release another reader's reference.
      const remaining = new Set(readers);
      for (const index of [...releases, ...readers.keys()]) {
        readers[index].release();
        remaining.delete(readers[index]);
        expect(destroyOld).toHaveBeenCalledTimes(remaining.size ? 0 : 1);
      }
      expect(destroy).not.toHaveBeenCalled();
      next.release();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(destroy).toHaveBeenCalledTimes(1);
    }), { seed: 2026, numRuns: 16 });
  });

  it("reuses a short reopen of the same immutable score version", async () => {
    const sameVersion = { ...options, versionId: "version-1" };
    const first = acquireReaderDocument(sameVersion);
    await first.promise;
    first.release();
    const second = acquireReaderDocument(sameVersion);
    await second.promise;

    expect(loadPdfDocument).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(15_000); // Cross the first lease’s original deadline.
    second.release();
    expect(destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("bounds retained PDF documents under rapid score switching", async () => {
    for (const scoreId of ["one", "two", "three"]) {
      const lease = acquireReaderDocument({ ...options, scoreId, source: `/${scoreId}.pdf`, versionId: "version-1" });
      await lease.promise;
      lease.release();
    }

    expect(loadPdfDocument).toHaveBeenCalledTimes(3);
    expect(destroy).toHaveBeenCalledTimes(1);

    const reopened = acquireReaderDocument({ ...options, scoreId: "one", source: "/one.pdf", versionId: "version-1" });
    await reopened.promise;
    expect(loadPdfDocument).toHaveBeenCalledTimes(4);
    reopened.release();
  });

  it("does not claim a version match before a PDF task exists", () => {
    expect(confirmReaderDocumentVersion({ ...score, scoreId: "not-opened", versionId: "version-1" })).toBe("missing");
  });

  it("invalidates on a version or owner change", async () => {
    const first = acquireReaderDocument(options);
    await first.promise;
    expect(confirmReaderDocumentVersion({ ...score, versionId: "version-1" })).toBe("match");
    expect(confirmReaderDocumentVersion({ ...score, versionId: "version-2" })).toBe("mismatch");
    first.release();
    await Promise.resolve();
    expect(destroy).toHaveBeenCalledTimes(1);

    const second = acquireReaderDocument({ ...options, versionId: "version-2" });
    await second.promise;
    activateReaderDocumentOwner(ownerB);
    await Promise.resolve();
    expect(destroy).toHaveBeenCalledTimes(2);
  });

  it("rejects when the downloaded current PDF differs from the bootstrap version", async () => {
    let resolveTask!: (value: { document: object; versionId: string }) => void;
    vi.mocked(loadPdfDocument).mockReturnValueOnce({
      promise: new Promise((resolve) => {
        resolveTask = resolve;
      }),
      destroy,
    } as never);
    const lease = acquireReaderDocument({ ...options, scoreId: "racing-replacement" });
    expect(confirmReaderDocumentVersion({ ...score, scoreId: "racing-replacement", versionId: "version-2" })).toBe("match");

    resolveTask({ document, versionId: "version-1" });

    await expect(lease.promise).rejects.toMatchObject({
      expectedVersionId: "version-2",
    });
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("releases a pending task without leaving a worker alive", async () => {
    vi.mocked(loadPdfDocument).mockReturnValueOnce(
      { promise: new Promise(() => {}), destroy } as never,
    );
    const lease = acquireReaderDocument({ ...options, scoreId: "pending", source: "/pending.pdf" });

    lease.release();
    await vi.advanceTimersByTimeAsync(15_000);

    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("replaces a pending task when the expected immutable version changes", async () => {
    const destroyPending = vi.fn().mockResolvedValue(undefined);
    vi.mocked(loadPdfDocument)
      .mockReturnValueOnce({
        promise: new Promise(() => {}),
        destroy: destroyPending,
      } as never)
      .mockReturnValueOnce({
        promise: Promise.resolve({ document, versionId: "version-2" }),
        destroy,
      } as never);
    const first = acquireReaderDocument({ ...options, scoreId: "changing", source: "/version-1.pdf", versionId: "version-1" });
    const second = acquireReaderDocument({ ...options, scoreId: "changing", source: "/version-2.pdf", versionId: "version-2" });

    await expect(second.promise).resolves.toBe(document);
    expect(loadPdfDocument).toHaveBeenCalledTimes(2);
    expect(destroyPending).not.toHaveBeenCalled();
    first.release();
    expect(destroyPending).toHaveBeenCalledTimes(1);
    second.release();
  });

  it("destroys a rejected PDF task and allows retrying the same version", async () => {
    const failedDestroy = vi.fn().mockResolvedValue(undefined);
    const failedPromise = Promise.reject(new Error("parse failed"));
    void failedPromise.catch(() => undefined);
    vi.mocked(loadPdfDocument).mockReturnValueOnce({
      promise: failedPromise,
      destroy: failedDestroy,
    } as never);
    const broken = { ...options, scoreId: "broken", source: "/broken.pdf", versionId: "version-1" };
    const lease = acquireReaderDocument(broken);

    await expect(lease.promise).rejects.toThrow("parse failed");
    expect(failedDestroy).toHaveBeenCalledTimes(1);
    const retry = acquireReaderDocument(broken);
    lease.release();
    await expect(retry.promise).resolves.toBe(document);
    retry.release();
  });
});

it("shares progress with active leases and detaches released or former-owner consumers", async () => {
  let emit!: NonNullable<Parameters<typeof loadPdfDocument>[2]>;
  vi.mocked(loadPdfDocument).mockImplementation((_source, _version, progress) => {
    emit = progress!;
    return { promise: new Promise(() => {}), destroy: vi.fn().mockResolvedValue(undefined) };
  });
  const options = { ownerKey: authenticatedLocalOwnerKey("a"), choirId: "drive", scoreId: "progress", source: "/v/pdf", sourceKind: "cloud" as const };
  const firstProgress = vi.fn();
  const first = acquireReaderDocument({ ...options, onProgress: firstProgress });
  emit({ phase: "file", loadedBytes: 12, totalBytes: 24 });
  const secondProgress = vi.fn();
  const second = acquireReaderDocument({ ...options, onProgress: secondProgress });
  expect(secondProgress).toHaveBeenLastCalledWith({ phase: "file", loadedBytes: 12, totalBytes: 24 });
  expect(loadPdfDocument).toHaveBeenCalledTimes(1);
  first.release();
  const count = firstProgress.mock.calls.length;
  emit({ phase: "document", loadedBytes: 24, totalBytes: 24 });
  expect(firstProgress).toHaveBeenCalledTimes(count);
  expect(secondProgress).toHaveBeenLastCalledWith({ phase: "document", loadedBytes: 24, totalBytes: 24 });
  activateReaderDocumentOwner(authenticatedLocalOwnerKey("b"));
  const remaining = secondProgress.mock.calls.length;
  emit({ phase: "file", loadedBytes: 1, totalBytes: null });
  expect(secondProgress).toHaveBeenCalledTimes(remaining);
  second.release();
  clearReaderDocumentCache();
});
