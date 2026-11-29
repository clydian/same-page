import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useFingerWriting } from "./use-finger-writing";

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

it("defaults on and restores the same owner's choice after remount", () => {
  const first = renderHook(() => useFingerWriting("user:one"));
  expect(first.result.current.allowed).toBe(true);
  act(() => first.result.current.setAllowed(false));
  first.unmount();
  const second = renderHook(({ owner }) => useFingerWriting(owner), { initialProps: { owner: "user:one" } });
  expect(second.result.current.allowed).toBe(false);
  second.rerender({ owner: "guest:preview" });
  expect(second.result.current.allowed).toBe(true);
  second.rerender({ owner: "user:two" });
  expect(second.result.current.allowed).toBe(true);
  second.rerender({ owner: "user:one" });
  act(() => second.result.current.setAllowed(true));
  expect(renderHook(() => useFingerWriting("user:one")).result.current.allowed).toBe(true);
});

it("retains the current choice if local storage is unavailable", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("unavailable"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("unavailable"); });
  const hook = renderHook(() => useFingerWriting("user:one"));
  expect(hook.result.current.allowed).toBe(true);
  act(() => hook.result.current.setAllowed(false));
  expect(hook.result.current.allowed).toBe(false);
});
