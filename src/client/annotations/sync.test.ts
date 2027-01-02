import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { annotationPushRequestSchema, DEFAULT_TEXT_FONT_SCALE } from "../../shared/annotations";
import {
  annotationRecordKey,
  localDatabase,
} from "../platform/local-database";
import {
  activateAuthenticatedLocalOwner,
  authenticatedLocalOwnerKey,
  createLocalWorkspace,
} from "../platform/local-workspace";
import {
  queueScoreDrafts,
  saveAnnotationDraft,
} from "./annotation-state";
import { pushPendingAnnotations, syncAnnotations } from "./sync";

const layerId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const layerResponse = (id: string) => Response.json({ layers: [{ id, kind: "personal", sharedSlot: null, name: "我的笔记", sortOrder: 10000, subscribed: true, subscriptionSource: "personal", displayColor: "#b4235a", colorSource: "personal", adminDefaultColor: null, driveSubscribed: null, driveColorOverride: null, scoreSubscriptionOverride: null, canEdit: true }], sharedLayerRevision: 0, permissions: { canManageLayers: false } });
const workspace = createLocalWorkspace(
  authenticatedLocalOwnerKey("user-1"),
  "choir-1",
  "score-1",
);
const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");

describe("bounded annotation push", () => {
  beforeEach(async () => {
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (_name: string, _options: LockOptions, action: (lock: object) => Promise<unknown>) => action({}),
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => layerResponse(layerId)));
    await localDatabase.open();
    await activateAuthenticatedLocalOwner("user-1");
    await Promise.all([
      localDatabase.annotations.clear(),
      localDatabase.annotationOutbox.clear(),
      localDatabase.annotationConflicts.clear(),
    ]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalLocks) {
      Object.defineProperty(navigator, "locks", originalLocks);
    } else {
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: undefined,
      });
    }
  });

  it("records a local pull checkpoint failure without exposing stored data", async () => {
    const { clearDiagnostics, exportDiagnostics } = await import("../diagnostics/diagnostics");
    clearDiagnostics();
    const error = new DOMException("private checkpoint details", "UnknownError");
    const get = vi.spyOn(localDatabase.annotationSyncCursors, "get").mockRejectedValueOnce(error);
    try {
      await expect(syncAnnotations(workspace, { pull: true })).rejects.toBe(error);
      expect(JSON.parse(exportDiagnostics()).records).toContainEqual(expect.objectContaining({ step: "sync-pull", errorType: "UnknownError" }));
      expect(exportDiagnostics()).not.toContain("private");
    } finally { get.mockRestore(); }
  });

  it("pulls readable cloud changes even when push is forbidden", async () => {
    const id = crypto.randomUUID(), layerId = crypto.randomUUID();
    await saveAnnotationDraft(workspace, { id, layerId, payload: { kind: "text", pageNumber: 1, x: .1, y: .2, fontScale: .024, text: "local" } });
    await queueScoreDrafts(workspace);
    const cloudId = crypto.randomUUID();
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (_url, init) => String(_url).endsWith("/layers") ? Response.json({ layers: [{ id: layerId, kind: "personal", sharedSlot: null, name: "我的笔记", sortOrder: 10000, subscribed: true, subscriptionSource: "personal", displayColor: "#b4235a", colorSource: "personal", adminDefaultColor: null, driveSubscribed: null, driveColorOverride: null, scoreSubscriptionOverride: null, canEdit: true }], sharedLayerRevision: 0, permissions: { canManageLayers: false } }) : init?.method === "POST"
      ? Response.json({}, { status: 403 })
      : Response.json({ cursor: 7, objects: [{ id: cloudId, layerId, version: 1, deleted: false, payload: { kind: "text", pageNumber: 1, x: .1, y: .2, fontScale: .024, text: "cloud" }, createdByDisplayName: "", updatedByDisplayName: "", updatedAt: 1 }] })));
    await expect(syncAnnotations(workspace, { pull: true })).rejects.toThrow();
    expect(await localDatabase.annotations.get(annotationRecordKey(workspace.scopeKey, cloudId))).toMatchObject({ state: "synced" });
    expect(await localDatabase.annotationOutbox.count()).toBe(1);
  });

  it("can prepare complete export data without uploading reliable local drafts", async () => {
    const id = crypto.randomUUID();
    await saveAnnotationDraft(workspace, { id, layerId, payload: { kind: "text", pageNumber: 1, x: .1, y: .2, fontScale: .024, text: "本机修改" } });
    await queueScoreDrafts(workspace);
    const request = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") throw new Error("Export must not require an upload");
      return String(url).endsWith("/layers") ? layerResponse(layerId) : Response.json({ cursor: 7, objects: [] });
    });
    vi.stubGlobal("fetch", request);
    await expect(syncAnnotations(workspace, { pull: true, push: false })).resolves.toEqual({ pushed: 0, pulled: 0 });
    expect(await localDatabase.annotationOutbox.count()).toBe(1);
    expect(await localDatabase.annotations.get(annotationRecordKey(workspace.scopeKey, id))).toMatchObject({ payload: { text: "本机修改" } });
  });

  it("returns busy immediately when another tab holds the Web Lock", async () => {
    Object.defineProperty(navigator, "locks", { configurable: true, value: {
      request: async (_name: string, options: LockOptions, action: (lock: null) => Promise<unknown>) => {
        expect(options.ifAvailable).toBe(true);
        return action(null);
      },
    }});
    await expect(pushPendingAnnotations(workspace, { maxOperations: 100 })).resolves.toBeUndefined();
  });

  it("keeps a mismatched receipt pending across restart and retries only its original operation", async () => {
    const first = crypto.randomUUID(), second = crypto.randomUUID();
    for (const id of [first, second]) {
      await saveAnnotationDraft(workspace, { id, layerId, payload: {
        kind: "text", pageNumber: 1, x: .1, y: .2, fontScale: DEFAULT_TEXT_FONT_SCALE, text: id,
      } });
    }
    await queueScoreDrafts(workspace);
    const original = (await localDatabase.annotationOutbox.toArray()).find(op => op.annotationId === first)!;
    const batches: string[][] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/layers")) return layerResponse(layerId);
      const { operations } = annotationPushRequestSchema.parse(JSON.parse(String(init?.body)));
      batches.push(operations.map(op => op.opId));
      // Apply the valid sibling first so a mismatched body would overwrite it.
      operations.sort((a, b) => Number(a.annotationId === first) - Number(b.annotationId === first));
      const results = operations.map(op => ({ opId: op.opId, status: "accepted", object: {
        id: batches.length === 1 ? second : op.annotationId, layerId, version: batches.length,
        deleted: false, payload: op.payload, createdByDisplayName: "", updatedByDisplayName: "", updatedAt: 1,
      } }));
      return Response.json({ results });
    });

    const push = () => pushPendingAnnotations(workspace, { maxOperations: 100 });
    await expect(push()).rejects.toThrow("annotation_push_incomplete_response");
    localDatabase.close();
    await localDatabase.open();
    const note = (id: string) => localDatabase.annotations.get(annotationRecordKey(workspace.scopeKey, id));
    expect(await note(first)).toMatchObject({ state: "pending", lastOpId: original.opId, payload: { text: first } });
    expect(await note(second)).toMatchObject({ state: "synced", payload: { text: second } });
    expect(await localDatabase.annotationOutbox.toArray()).toMatchObject([{ annotationId: first, opId: original.opId }]);

    expect(await push()).toBe(1);
    expect(batches[0]).toContain(original.opId);
    expect(batches[1]).toEqual([original.opId]);
    expect(await note(first)).toMatchObject({ state: "synced", version: 2 });
    expect(await localDatabase.annotationOutbox.count()).toBe(0);
  });

  it("drains mixed offline notes in UTF-8 byte-bounded requests without dropping any operation", async () => {
    const points = Array.from({ length: 300 }, (_, i) => ({
      x: .1372419876345 + i / 299 * .6134123541245,
      y: .4782341241342 + Math.sin(i / 299 * Math.PI * 2) * .0734123541321,
      pressure: .5, tiltX: 0, tiltY: 0, twist: 0,
    }));
    for (let i = 0; i < 100; i++) {
      await saveAnnotationDraft(workspace, { id: crypto.randomUUID(), layerId, payload: i < 80
        ? { kind: "text", pageNumber: 1, x: .2, y: .3, fontScale: .024, text: "排".repeat(1000) }
        : { kind: "ink", pageNumber: 1, brush: "pen", nib: "round", pressureMode: "uniform", strokeWidth: .003, points } });
    }
    await queueScoreDrafts(workspace);
    const queued = await localDatabase.annotationOutbox.toArray();
    const sent: string[] = [];
    const requestSizes: number[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith("/layers")) return layerResponse(layerId);
      const raw = String(init?.body);
      const size = new TextEncoder().encode(raw).byteLength;
      expect(size).toBeLessThanOrEqual(512_000);
      requestSizes.push(size);
      const body = annotationPushRequestSchema.parse(JSON.parse(raw));
      sent.push(...body.operations.map(op => op.opId));
      return Response.json({ results: body.operations.map(op => ({ opId: op.opId, status: "accepted",
        object: { id: op.annotationId, layerId: op.layerId, version: 1, deleted: false, payload: op.payload,
          createdByDisplayName: "", updatedByDisplayName: "", updatedAt: 1 } })) });
    }));
    await expect(pushPendingAnnotations(workspace, { maxOperations: 100 })).resolves.toBe(100);
    expect(requestSizes.length).toBeGreaterThan(1);
    expect(sent.sort()).toEqual(queued.map(op => op.opId).sort());
    expect(await localDatabase.annotationOutbox.count()).toBe(0);
    expect((await localDatabase.annotations.toArray()).every(note => note.state === "synced")).toBe(true);
  });

  it("retries an oversized single legacy stroke unchanged after a lost response, then drains smaller notes", async () => {
    const id = crypto.randomUUID();
    const payload = { kind: "ink" as const, pageNumber: 1, brush: "pen" as const,
      nib: "round" as const, pressureMode: "uniform" as const, strokeWidth: .003,
      points: Array.from({ length: 5000 }, (_, i) => ({ x: .123456789012345 + i / 5000 * .7,
        y: .234567890123456 + i / 5000 * .6, pressure: .48123412413 + Math.sin(i / 5000 * Math.PI) * .2,
        tiltX: 0, tiltY: 0, twist: 0 })) };
    await saveAnnotationDraft(workspace, { id, layerId, payload });
    await queueScoreDrafts(workspace);
    const original = (await localDatabase.annotationOutbox.toArray())[0]!;
    await saveAnnotationDraft(workspace, { id: crypto.randomUUID(), layerId,
      payload: { kind: "text", pageNumber: 1, x: .2, y: .3, fontScale: .024, text: "另一条草稿" } });
    await queueScoreDrafts(workspace);
    let loseResponse = true;
    let largeAttempts = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith("/layers")) return layerResponse(layerId);
      const body = annotationPushRequestSchema.parse(JSON.parse(String(init?.body)));
      const large = body.operations.find(op => op.annotationId === id);
      if (large) {
        largeAttempts++;
        expect(body.operations).toHaveLength(1);
        expect(new TextEncoder().encode(String(init?.body)).byteLength).toBeGreaterThan(512_000);
        expect(large).toEqual({ opId: original.opId, annotationId: id, layerId, baseVersion: 0, type: "upsert", payload });
        if (loseResponse) { loseResponse = false; throw new TypeError("response lost"); }
      }
      return Response.json({ results: body.operations.map(op => ({ opId: op.opId, status: "accepted",
        object: { id: op.annotationId, layerId: op.layerId, version: 1, deleted: false, payload: op.payload,
          createdByDisplayName: "", updatedByDisplayName: "", updatedAt: 1 } })) });
    }));
    await expect(pushPendingAnnotations(workspace, { maxOperations: 100 })).rejects.toThrow("response lost");
    localDatabase.close();
    await localDatabase.open();
    await expect(pushPendingAnnotations(workspace, { maxOperations: 100 })).resolves.toBe(2);
    expect(largeAttempts).toBe(2);
    expect(await localDatabase.annotationOutbox.count()).toBe(0);
    expect(await localDatabase.annotations.get(annotationRecordKey(workspace.scopeKey, id))).toMatchObject({ payload, state: "synced" });
  });

  it("leaves work beyond the application recovery limit for a later trigger", async () => {
    await localDatabase.annotationOutbox.bulkPut(
      Array.from({ length: 101 }, (_, index) => ({
        opId: `op-${index}`,
        ...workspace,
        annotationId: `annotation-${index}`,
        layerId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        baseVersion: 0,
        type: "upsert" as const,
        payload: {
          kind: "text" as const,
          pageNumber: 1,
          x: 0.1,
          y: 0.2,
          fontScale: DEFAULT_TEXT_FONT_SCALE,
          text: String(index),
        },
        attemptedAt: null,
        createdAt: index,
      })),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (_input, init?: RequestInit) => {
        if (String(_input).endsWith("/layers")) return layerResponse(layerId);
        const body = JSON.parse(String(init?.body)) as {
          operations: Array<{ opId: string }>;
        };
        return Response.json({
          results: body.operations.map(({ opId }) => ({
            opId,
            status: "op_id_reused",
          })),
        });
      }),
    );

    await expect(
      pushPendingAnnotations(workspace, { maxOperations: 100 }),
    ).resolves.toBe(100);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await localDatabase.annotationOutbox.count()).toBe(1);
  });

  it("drains an attempted create before its deferred positive-version delete", async () => {
    const annotationId = crypto.randomUUID();
    const layerId = crypto.randomUUID();
    const payload = {
      kind: "text" as const,
      pageNumber: 1,
      x: 0.1,
      y: 0.2,
      fontScale: DEFAULT_TEXT_FONT_SCALE,
      text: "短暂存在",
    };
    await saveAnnotationDraft(workspace, {
      id: annotationId,
      layerId,
      payload,
    });
    await queueScoreDrafts(workspace);
    const create = (await localDatabase.annotationOutbox.toArray())[0]!;
    await localDatabase.annotationOutbox.update(create.opId, { attemptedAt: 1 });
    await saveAnnotationDraft(workspace, {
      id: annotationId,
      layerId,
      payload: null,
      deleted: true,
    });
    await queueScoreDrafts(workspace);

    const sent: Array<{
      opId: string;
      baseVersion: number;
      type: "upsert" | "delete";
    }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (_input, init?: RequestInit) => {
        if (String(_input).endsWith("/layers")) return layerResponse(layerId);
        const body = JSON.parse(String(init?.body)) as {
          operations: typeof sent;
        };
        const operation = body.operations[0]!;
        sent.push(operation);
        return Response.json({
          results: [
            operation.type === "upsert"
              ? {
                  opId: operation.opId,
                  status: "accepted",
                  object: {
                    id: annotationId,
                    layerId,
                    version: 1,
                    deleted: false,
                    payload,
                    createdByDisplayName: "我",
                    updatedByDisplayName: "我",
                    updatedAt: 1,
                  },
                }
              : {
                  opId: operation.opId,
                  status: "accepted",
                  object: {
                    id: annotationId,
                    layerId,
                    version: 2,
                    deleted: true,
                    payload: null,
                    createdByDisplayName: "我",
                    updatedByDisplayName: "我",
                    updatedAt: 2,
                  },
                },
          ],
        });
      }),
    );

    await expect(
      pushPendingAnnotations(workspace, { maxOperations: 100 }),
    ).resolves.toBe(2);
    expect(sent).toEqual([
      expect.objectContaining({
        opId: create.opId,
        baseVersion: 0,
        type: "upsert",
      }),
      expect.objectContaining({ baseVersion: 1, type: "delete" }),
    ]);
    expect(await localDatabase.annotationOutbox.count()).toBe(0);
    expect(await localDatabase.annotationConflicts.count()).toBe(0);
    expect(await localDatabase.annotations.toCollection().first()).toMatchObject({
      version: 2,
      deleted: true,
      state: "synced",
    });
  });

  it("replays the original create opId after an accepted response is lost and the app restarts", async () => {
    const annotationId = crypto.randomUUID();
    const layerId = crypto.randomUUID();
    const payload = {
      kind: "text" as const,
      pageNumber: 1,
      x: 0.1,
      y: 0.2,
      fontScale: DEFAULT_TEXT_FONT_SCALE,
      text: "服务端已接受",
    };
    await saveAnnotationDraft(workspace, {
      id: annotationId,
      layerId,
      payload,
    });
    await queueScoreDrafts(workspace);
    const create = (await localDatabase.annotationOutbox.toArray())[0]!;
    const sent: Array<{
      opId: string;
      baseVersion: number;
      type: "upsert" | "delete";
    }> = [];
    let requestCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (_input, init?: RequestInit) => {
        if (String(_input).endsWith("/layers")) return layerResponse(layerId);
        const body = JSON.parse(String(init?.body)) as {
          operations: typeof sent;
        };
        const operation = body.operations[0]!;
        sent.push(operation);
        requestCount += 1;
        if (requestCount === 1) {
          throw new TypeError("response_lost_after_accept");
        }
        return Response.json({
          results: [
            operation.type === "upsert"
              ? {
                  opId: operation.opId,
                  status: "accepted",
                  object: {
                    id: annotationId,
                    layerId,
                    version: 1,
                    deleted: false,
                    payload,
                    createdByDisplayName: "我",
                    updatedByDisplayName: "我",
                    updatedAt: 1,
                  },
                }
              : {
                  opId: operation.opId,
                  status: "accepted",
                  object: {
                    id: annotationId,
                    layerId,
                    version: 2,
                    deleted: true,
                    payload: null,
                    createdByDisplayName: "我",
                    updatedByDisplayName: "我",
                    updatedAt: 2,
                  },
                },
          ],
        });
      }),
    );

    await expect(
      pushPendingAnnotations(workspace, { maxOperations: 100 }),
    ).rejects.toThrow("response_lost_after_accept");
    expect(await localDatabase.annotationOutbox.get(create.opId)).toMatchObject({
      attemptedAt: expect.any(Number),
    });
    await saveAnnotationDraft(workspace, {
      id: annotationId,
      layerId,
      payload: null,
      deleted: true,
    });
    await queueScoreDrafts(workspace);
    localDatabase.close();
    await localDatabase.open();

    await expect(
      pushPendingAnnotations(workspace, { maxOperations: 100 }),
    ).resolves.toBe(2);
    expect(sent).toEqual([
      expect.objectContaining({ opId: create.opId, type: "upsert" }),
      expect.objectContaining({ opId: create.opId, type: "upsert" }),
      expect.objectContaining({ baseVersion: 1, type: "delete" }),
    ]);
    expect(await localDatabase.annotationOutbox.count()).toBe(0);
    expect(await localDatabase.annotationConflicts.count()).toBe(0);
  });

  it("folds a legacy version-zero delete without poisoning other outbox work", async () => {
    await localDatabase.annotationOutbox.put({
      opId: "legacy-invalid-delete",
      ...workspace,
      annotationId: "annotation-1",
      layerId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      baseVersion: 0,
      type: "delete",
      payload: null,
      attemptedAt: null,
      createdAt: 1,
    });
    await localDatabase.annotationOutbox.put({
      opId: "valid-create",
      ...workspace,
      annotationId: "annotation-2",
      layerId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      baseVersion: 0,
      type: "upsert",
      payload: {
        kind: "text",
        pageNumber: 1,
        x: 0.1,
        y: 0.2,
        fontScale: DEFAULT_TEXT_FONT_SCALE,
        text: "不应被阻断",
      },
      attemptedAt: null,
      createdAt: 2,
    });
    const send = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (_input, init?: RequestInit) => {
        if (String(_input).endsWith("/layers")) return layerResponse(layerId);
        send();
        const body = JSON.parse(String(init?.body)) as {
          operations: Array<{ opId: string }>;
        };
        return Response.json({
          results: body.operations.map(({ opId }) => ({
            opId,
            status: "op_id_reused",
          })),
        });
      }),
    );

    await expect(
      pushPendingAnnotations(workspace, { maxOperations: 100 }),
    ).resolves.toBe(1);
    expect(send).toHaveBeenCalledOnce();
    expect(
      await localDatabase.annotationOutbox.get("legacy-invalid-delete"),
    ).toBeUndefined();
    expect(await localDatabase.annotationOutbox.count()).toBe(0);
  });

  it("does not remove a separate positive-version conflict while folding an invalid delete", async () => {
    const annotationId = "annotation-with-real-conflict";
    const layerId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    await localDatabase.annotations.put({
      key: annotationRecordKey(workspace.scopeKey, annotationId),
      ...workspace,
      id: annotationId,
      layerId,
      version: 2,
      baseVersion: 2,
      deleted: true,
      payload: null,
      state: "conflict",
      lastOpId: "positive-version-conflict",
      syncErrorCode: null,
      updatedAt: 1,
    });
    await localDatabase.annotationConflicts.put({
      opId: "positive-version-conflict",
      ...workspace,
      annotationId,
      layerId,
      localPayload: null,
      localDeleted: true,
      canonical: null,
      createdAt: 1,
    });
    await localDatabase.annotationOutbox.put({
      opId: "unrelated-invalid-delete",
      ...workspace,
      annotationId,
      layerId,
      baseVersion: 0,
      type: "delete",
      payload: null,
      attemptedAt: null,
      createdAt: 2,
    });

    await expect(
      pushPendingAnnotations(workspace, { maxOperations: 100 }),
    ).resolves.toBe(0);
    expect(await localDatabase.annotationConflicts.get("positive-version-conflict"))
      .toMatchObject({ localDeleted: true, canonical: null });
    expect(
      await localDatabase.annotations.get(
        annotationRecordKey(workspace.scopeKey, annotationId),
      ),
    ).toMatchObject({ version: 2, state: "conflict" });
  });
});
