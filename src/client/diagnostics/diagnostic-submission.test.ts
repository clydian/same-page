import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearDiagnostics, recordFailure } from "./diagnostics";
import { captureDiagnosticReport, diagnosticEnvironment, getDiagnosticSubmission, sendDiagnosticReport, setDiagnosticDescription } from "./diagnostic-submission";
import { rememberStartup } from "./startup";
import { diagnosticReportSchema } from "../../shared/diagnostic-report";
import { rememberUpdateFailure } from "../updates/update-diagnostics";

beforeEach(() => { clearDiagnostics(); vi.spyOn(navigator, "onLine", "get").mockReturnValue(true); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it("captures a validated installer failure, clears it with the incident and never retains raw errors", () => {
  rememberUpdateFailure({ reason: "capacity-protected", buildId: "abcdef1" });
  expect(captureDiagnosticReport("", null).update?.failure).toEqual({ reason: "capacity-protected", buildId: "abcdef1" });
  rememberUpdateFailure({ reason: "private raw exception", buildId: "https://private.test" });
  expect(captureDiagnosticReport("", null).update?.failure?.reason).toBe("capacity-protected");
  clearDiagnostics();
  expect(captureDiagnosticReport("", null).update).toBeUndefined();
});

it("strips update diagnostics only after an explicit first legacy rejection", async () => {
  rememberUpdateFailure({ reason: "quota-exceeded", buildId: "abcdef1" });
  rememberStartup({ entry: "legacy-root", mode: "fullscreen", identity: "unreachable", localOwner: true, outcome: "unavailable" });
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)); bodies.push(body);
    return bodies.length === 1 ? new Response(null, { status: 400 }) : Response.json({ id: body.id });
  }));
  await sendDiagnosticReport(null);
  expect(getDiagnosticSubmission().phase).toBe("sent");
  expect(bodies[0].startup).toMatchObject({ entry: "legacy-root", mode: "fullscreen" });
  expect(bodies[1].startup).toBeUndefined();
  expect(bodies[0].update).toBeDefined();
  expect(bodies[1].update).toBeUndefined();
  expect(bodies[1].id).toBe(bodies[0].id);
});

it("captures only parsed environment tokens and fixed reader state, never raw UA/URLs", () => {
  const environment = diagnosticEnvironment("private-identity Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Version/18.1 Mobile Safari/604.1 https://private.test/?token=secret");
  expect(environment.browser).toBe("safari");
  expect(environment.browserVersion).toBe("18.1");
  expect(environment.system).toBe("ios");
  expect(environment.systemVersion).toBe("18.1");
  expect(JSON.stringify(environment)).not.toMatch(/private|token|secret|https/);
  recordFailure({ operation: "pdf", category: "internal", stage: "decode" });
  const report = captureDiagnosticReport("optional user text", { interactionMode: "editing", pendingCount: 2, conflictCount: null });
  expect(report.records[0].operation).toBe("pdf");
  expect(report.reader?.pendingCount).toBe(2);
  expect(report.description).toBe("optional user text");
});

it("does not send until requested; uncertain retry sends the exact original report without credentials", async () => {
  const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("offline"));
  vi.stubGlobal("fetch", fetchMock);
  setDiagnosticDescription("first incident");
  expect(fetchMock).not.toHaveBeenCalled();
  await sendDiagnosticReport(null);
  const first = getDiagnosticSubmission().report!;
  expect(getDiagnosticSubmission().phase).toBe("failed");
  recordFailure({ operation: "sync", category: "network" });
  setDiagnosticDescription("must not replace the frozen incident");
  fetchMock.mockResolvedValueOnce(Response.json({ id: first.id }));
  await sendDiagnosticReport(null);
  expect(getDiagnosticSubmission().phase).toBe("sent");
  expect(fetchMock.mock.calls[0][1].body).toBe(fetchMock.mock.calls[1][1].body);
  expect(fetchMock.mock.calls[1][1].credentials).toBe("omit");
  expect(first.records).toEqual([]);
  expect(first.description).toBe("first incident");
});

it("keeps an offline report in memory without dispatching a request", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  setDiagnosticDescription("cannot load");
  await sendDiagnosticReport(null);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(getDiagnosticSubmission().report?.description).toBe("cannot load");
  expect(getDiagnosticSubmission().message).toContain("当前离线");
});

it("clears the snapshot/description on identity switch and ignores a late receipt", async () => {
  let resolve!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(done => { resolve = done; })));
  setDiagnosticDescription("old identity text");
  const sending = sendDiagnosticReport(null);
  const id = getDiagnosticSubmission().report!.id;
  clearDiagnostics();
  resolve(Response.json({ id })); await sending;
  expect(getDiagnosticSubmission()).toEqual({ description: "", report: null, phase: "idle", message: "" });
});

it("times out an unconfirmed request and prevents double-click duplicate dispatch", async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  }));
  vi.stubGlobal("fetch", fetchMock);
  const sending = sendDiagnosticReport(null);
  await sendDiagnosticReport(null);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(15_000); await sending;
  expect(getDiagnosticSubmission().phase).toBe("failed");
  expect(getDiagnosticSubmission().message).toContain("尚未确认收到");
  expect(getDiagnosticSubmission().report).not.toBeNull();
});

it("handles rate limits and a mismatched receipt without claiming success", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(null, { status: 429 })).mockResolvedValueOnce(Response.json({ id: crypto.randomUUID() })));
  await sendDiagnosticReport(null);
  expect(getDiagnosticSubmission().message).toContain("过于频繁");
  await sendDiagnosticReport(null);
  expect(getDiagnosticSubmission().phase).toBe("failed");
  expect(getDiagnosticSubmission().message).toContain("尚未确认收到");
});

it("never claims non-delivery when connectivity drops after dispatch or an uncertain retry", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const fetchMock = vi.fn(async () => { online.mockReturnValue(false); throw new TypeError("response lost"); });
  vi.stubGlobal("fetch", fetchMock);
  await sendDiagnosticReport(null);
  expect(getDiagnosticSubmission().message).toContain("当前离线，尚未确认收到");
  expect(getDiagnosticSubmission().message).not.toContain("尚未发送");
  await sendDiagnosticReport(null);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(getDiagnosticSubmission().message).toContain("尚未确认收到");
});

it("downgrades optional opening fields only after an explicit old-schema rejection, retaining that payload for uncertain retries", async () => {
  const opening = { phase: "file" as const, source: "cloud" as const, loadedBytes: 12, totalBytes: 24, elapsedMs: 1200, phaseElapsedMs: 1000, lastProgressAgoMs: 0, durations: { file: 1000 } };
  recordFailure({ operation: "pdf", category: "network", opening });
  const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, { status: 400 })).mockRejectedValueOnce(new TypeError("lost"));
  vi.stubGlobal("fetch", fetchMock);
  await sendDiagnosticReport({ interactionMode: "reading", pendingCount: 0, conflictCount: 0, opening });
  const first = JSON.parse(fetchMock.mock.calls[0][1].body);
  const legacy = JSON.parse(fetchMock.mock.calls[1][1].body);
  expect(first.reader.opening).toEqual(opening);
  expect(first.retentionDays).toBe(180);
  expect(legacy.retentionDays).toBeUndefined();
  expect(legacy.id).toBe(first.id);
  expect(legacy.reader.opening).toBeUndefined();
  expect(legacy.records[0].opening).toBeUndefined();
  expect(getDiagnosticSubmission().phase).toBe("failed");
  fetchMock.mockResolvedValueOnce(Response.json({ id: first.id }));
  await sendDiagnosticReport(null);
  expect(fetchMock.mock.calls[2][1].body).toBe(fetchMock.mock.calls[1][1].body);
  expect(getDiagnosticSubmission().phase).toBe("sent");
});

it("does not retry a deleted report into existence and explains how to send a new incident", async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, { status: 410 }));
  vi.stubGlobal("fetch", fetchMock);
  await sendDiagnosticReport(null);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(getDiagnosticSubmission().phase).toBe("failed");
  expect(getDiagnosticSubmission().message).toContain("已被维护人员删除");
});

it("never rewrites a possibly stored report when a later retry meets an old Worker", async () => {
  const opening = { phase: "file" as const, source: "cloud" as const, loadedBytes: 12, totalBytes: 24, elapsedMs: 1200, phaseElapsedMs: 1000, lastProgressAgoMs: 0, durations: { file: 1000 } };
  const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("receipt lost"));
  vi.stubGlobal("fetch", fetchMock);
  await sendDiagnosticReport({ interactionMode: "reading", pendingCount: 0, conflictCount: 0, opening });
  const first = getDiagnosticSubmission().report!;
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 400 }));
  await sendDiagnosticReport(null);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(getDiagnosticSubmission().report).toEqual(first);
  fetchMock.mockResolvedValueOnce(Response.json({ id: first.id }));
  await sendDiagnosticReport(null);
  expect(fetchMock.mock.calls[2][1].body).toBe(fetchMock.mock.calls[0][1].body);
  expect(getDiagnosticSubmission().phase).toBe("sent");
});

it('sends bounded PDF render facts only on request and strips them for an old strict Worker', async () => {
  const render = { reason: 'budget' as const, page: 14, pageCount: 60, mode: 'continuous' as const, width: 1200,
    devicePixelRatio: 2, priority: 0, maxPixels: 4194304, residentPixels: 25165824, residentCanvases: 7, automaticRetries: 1 };
  const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, {status: 400})).mockImplementationOnce((_url, init) => Promise.resolve(Response.json({id: JSON.parse(init.body).id})));
  vi.stubGlobal('fetch', fetchMock);
  recordFailure({ operation: 'pdf', category: 'internal', render });
  expect(fetchMock).not.toHaveBeenCalled();
  await sendDiagnosticReport(null);
  const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
  const fallback = JSON.parse(fetchMock.mock.calls[1][1].body);
  expect(sent.records[0].render).toEqual(render);
  expect(fallback.id).toBe(sent.id);
  expect(fallback.records[0].render).toBeUndefined();
  expect(getDiagnosticSubmission().phase).toBe('sent');
});

it("only accepts fixed startup facts and clears them with the incident", () => {
  rememberStartup({ entry: "app", mode: "standalone", identity: "authenticated", localOwner: true, outcome: "join" });
  const report = captureDiagnosticReport("", null);
  expect(report.startup?.outcome).toBe("join");
  expect(diagnosticReportSchema.safeParse({ ...report, startup: { ...report.startup, url: "/#invite=secret" } }).success).toBe(false);
  clearDiagnostics();
  expect(captureDiagnosticReport("", null).startup).toBeUndefined();
});
