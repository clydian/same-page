import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useEditingTool } from "./use-editing-tool";
import { useToolStyle } from "./use-tool-style";

afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });
it("uses the entry setting for each new session and leaves the active tool and its style alone when saving it", () => {
  const hook = renderHook(({ owner }) => {
    const choice = useEditingTool(owner);
    return { ...choice, ...useToolStyle(owner, choice.tool) };
  }, { initialProps: { owner: "user:one" } });
  act(() => hook.result.current.startTool(false));
  expect(hook.result.current.tool).toBe("ink");
  expect(localStorage.getItem("note-last-tool:user:one")).toBeNull();
  act(() => hook.result.current.selectTool("highlighter"));
  act(() => hook.result.current.setStyle({ ...hook.result.current.style, opacity: .6 }));
  act(() => hook.result.current.setEntryToolMode("text"));
  expect(hook.result.current.tool).toBe("highlighter");
  expect(hook.result.current.style.opacity).toBe(.6);
  act(() => hook.result.current.startTool(false));
  expect(hook.result.current.tool).toBe("text");
  act(() => hook.result.current.selectTool("ink"));
  expect(hook.result.current.entryToolMode).toBe("text");
  act(() => hook.result.current.startTool(false));
  expect(hook.result.current.tool).toBe("text");
  act(() => hook.result.current.selectTool("highlighter"));
  expect(hook.result.current.style.opacity).toBe(.6);
  hook.unmount();
  const reopened = renderHook(() => useEditingTool("user:one"));
  act(() => reopened.result.current.startTool(false));
  expect(reopened.result.current.tool).toBe("text");
});

it("uses ink for last-used mode until a tool is selected", () => {
  localStorage.setItem("note-entry-tool:user:one", "last");
  const hook = renderHook(() => useEditingTool("user:one"));
  act(() => hook.result.current.startTool(false));
  expect(hook.result.current.tool).toBe("ink");
  expect(localStorage.getItem("note-last-tool:user:one")).toBeNull();
});

it("keeps manual memory across mounts and isolates it by owner", () => {
  const hook = renderHook(({ owner }) => useEditingTool(owner), { initialProps: { owner: "user:one" } });
  act(() => hook.result.current.setEntryToolMode("last"));
  act(() => hook.result.current.selectTool("highlighter"));
  act(() => hook.result.current.selectTool("eraser"));
  expect(hook.result.current.tool).toBe("eraser");
  act(() => hook.result.current.startTool(true));
  expect(hook.result.current.tool).toBe("ink");
  expect(localStorage.getItem("note-last-tool:user:one")).toBe("highlighter");
  act(() => hook.result.current.startTool(false));
  expect(hook.result.current.tool).toBe("highlighter");
  hook.rerender({ owner: "guest:drive" });
  act(() => hook.result.current.startTool(false));
  expect(hook.result.current.tool).toBe("ink");
  hook.rerender({ owner: "user:two" });
  act(() => hook.result.current.startTool(false));
  expect(hook.result.current.tool).toBe("ink");
  hook.rerender({ owner: "user:one" });
  act(() => hook.result.current.startTool(false));
  expect(hook.result.current.tool).toBe("highlighter");
  hook.unmount();
  const reopened = renderHook(() => useEditingTool("user:one"));
  act(() => reopened.result.current.startTool(false));
  expect(reopened.result.current.tool).toBe("highlighter");
});

it("uses ink for a legacy eraser and remembers shapes and selection as manual tools", () => {
  localStorage.setItem("note-entry-tool:user:one", "last");
  localStorage.setItem("note-last-tool:user:one", "eraser");
  const hook = renderHook(() => useEditingTool("user:one"));
  act(() => hook.result.current.startTool(false));
  expect(hook.result.current.tool).toBe("ink");
  for (const tool of ["rectangle", "ellipse", "select"] as const) {
    act(() => hook.result.current.selectTool(tool));
    act(() => hook.result.current.selectTool("eraser"));
    act(() => hook.result.current.startTool(false));
    expect(hook.result.current.tool).toBe(tool);
  }
});

it("falls back on invalid or unreadable storage and retains a choice when writing fails", () => {
  localStorage.setItem("note-entry-tool:user:one", "invalid");
  localStorage.setItem("note-last-tool:user:one", "invalid");
  const invalid = renderHook(() => useEditingTool("user:one"));
  act(() => invalid.result.current.startTool(false));
  expect(invalid.result.current.tool).toBe("ink");
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("unavailable"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("unavailable"); });
  const hook = renderHook(() => useEditingTool("user:two"));
  expect(hook.result.current.entryToolMode).toBe("ink");
  expect(hook.result.current.tool).toBe("ink");
  act(() => hook.result.current.setEntryToolMode("last"));
  act(() => hook.result.current.selectTool("ellipse"));
  act(() => hook.result.current.selectTool("eraser"));
  act(() => hook.result.current.startTool(false));
  expect(hook.result.current.tool).toBe("ellipse");
});

it("remembers new text size and alignment across mounts while isolating owners", () => {
  const first = renderHook(() => useToolStyle("user:one", "text"));
  expect(first.result.current.style).toMatchObject({ fontScale: .016, textAlign: "center" });
  act(() => first.result.current.setStyle({ ...first.result.current.style, fontScale: .02, textAlign: "right" }));
  first.unmount();
  expect(renderHook(() => useToolStyle("user:one", "text")).result.current.style).toMatchObject({ fontScale: .02, textAlign: "right" });
  expect(renderHook(() => useToolStyle("user:two", "text")).result.current.style).toMatchObject({ fontScale: .016, textAlign: "center" });
});
