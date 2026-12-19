import { lazy } from "react";
import { act, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { RouteContent } from "./route-content";
import { TaskHeader } from "./task-header";

it("keeps route-specific navigation reachable while preferences load", () => {
  const Pending = lazy(() => new Promise<{ default: () => null }>(() => {}));
  render(<MemoryRouter initialEntries={["/choirs/drive/preferences"]}><RouteContent><Pending /></RouteContent></MemoryRouter>);
  expect(screen.getByRole("heading", { name: "阅读偏好" })).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("正在加载阅读偏好");
  expect(screen.getByRole("link", { name: "返回云盘" })).toHaveAttribute("href", "/choirs/drive");
  expect(screen.queryByRole("button", { name: "重新加载页面" })).not.toBeInTheDocument();
  expect(screen.queryByText("正在打开乐谱…")).not.toBeInTheDocument();
});

it("offers exit and retry when the route module rejects", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const Failed = lazy(() => Promise.reject(new Error("chunk unavailable")));
  try {
    render(<MemoryRouter initialEntries={["/choirs/drive/preferences"]}><RouteContent><Failed /></RouteContent></MemoryRouter>);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("heading", { name: "暂时无法打开「阅读偏好」" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "返回云盘" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新加载页面" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "反馈问题" })).toHaveAttribute("href", "/diagnostics");
  } finally { error.mockRestore(); }
});

it("shows only the content-first reader shell while the module loads", () => {
  const Pending = lazy(() => new Promise<{ default: () => null }>(() => {}));
  render(<MemoryRouter initialEntries={["/choirs/drive/scores/score"]}><RouteContent><Pending /></RouteContent></MemoryRouter>);
  expect(screen.getByRole("main")).toHaveClass("reader-shell");
  expect(screen.getByRole("status")).toHaveTextContent("正在打开乐谱");
  expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  expect(screen.queryByText("重新加载页面")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "返回云盘" })).toBeInTheDocument();
});

it("records render failures without serializing private messages or component stacks", async () => {
  const { clearDiagnostics, exportDiagnostics } = await import("../diagnostics/diagnostics");
  clearDiagnostics();
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  function Failed(): never { throw new RangeError("private score name and points"); }
  try {
    render(<MemoryRouter initialEntries={["/choirs/drive/scores/score"]}><RouteContent><Failed /></RouteContent></MemoryRouter>);
    expect(screen.getByRole("alert")).toHaveTextContent("暂时无法打开「乐谱阅读器」");
    const report = exportDiagnostics();
    expect(report).toContain('"route-render"');
    expect(report).toContain('"RangeError"');
    expect(report).not.toMatch(/private score|points|Failed|\/choirs/);
  } finally { quiet.mockRestore(); clearDiagnostics(); }
});


it("retains the owning route header when lazy content fails", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  let reject!: (error: Error) => void;
  const Pending = lazy(() => new Promise<{default: () => null}>((_, fail) => { reject = fail; }));
  try {
    render(<MemoryRouter initialEntries={["/privacy"]}>
      <TaskHeader title="隐私政策" backTo="/drives" />
      <RouteContent showHeader={false}><Pending /></RouteContent>
    </MemoryRouter>);
    const back = screen.getByRole("button", {name: "返回"});
    expect(screen.getAllByRole("heading", {name: "隐私政策"})).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("正在加载隐私政策");
    await act(async () => { reject(new Error("fixture module unavailable")); });
    expect(await screen.findByRole("alert")).toHaveTextContent("暂时无法打开「隐私政策」");
    expect(screen.getByRole("button", {name: "返回"})).toBe(back);
    expect(back.isConnected).toBe(true);
    expect(screen.getAllByRole("heading", {name: "隐私政策"})).toHaveLength(1);
  } finally { quiet.mockRestore(); }
});
