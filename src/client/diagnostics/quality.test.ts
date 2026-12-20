import { afterEach, expect, it, vi } from "vitest";
import { observe, setQualityConsent } from "./quality";

vi.mock("../../shared/build", () => ({ buildVersion: "v26.11.01.1200" }));
afterEach(() => {
  setQualityConsent(false);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("drops disabled activity, keeps only ordinals and cancels a stalled submission on opt-out", async () => {
  vi.useFakeTimers();
  vi.stubEnv("VITE_QUALITY_ENABLED", "true");
  vi.spyOn(Math, "random").mockReturnValue(0.01);
  const send = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", send);
  observe("download", "private")("verified");
  await vi.advanceTimersByTimeAsync(5000);
  expect(send).not.toHaveBeenCalled();
  setQualityConsent(true);
  const one = observe("download", "private");
  observe("download", "second")("verified");
  one("withdrawn");
  await vi.advanceTimersByTimeAsync(5000);
  const init = send.mock.calls[0][1]!;
  expect(init.credentials).toBe("omit");
  expect(init.body).not.toContain("private");
  expect(JSON.parse(String(init.body))).toMatchObject({ lane: "random", spans: [
    { file: 1, result: "withdrawn" }, { file: 2, result: "verified" },
  ] });
  observe("open", "third")("selected");
  setQualityConsent(false);
  expect(init.signal?.aborted).toBe(true);
  expect(localStorage.getItem("quality-pending-v1")).toBeNull();
});

it("skips observation when the browser denies storage", async () => {
  vi.useFakeTimers();
  vi.stubEnv("VITE_QUALITY_ENABLED", "true");
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  vi.stubGlobal("localStorage", {
    getItem() { throw new DOMException("denied", "SecurityError"); },
    setItem() { throw new DOMException("denied", "SecurityError"); },
  });
  expect(setQualityConsent(true)).toBeNull();
  observe("launch")("failed");
  await vi.advanceTimersByTimeAsync(60000);
  expect(send).not.toHaveBeenCalled();
});
