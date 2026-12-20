import { fireEvent, render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { PreloadedRoute } from "../components/route-content";
import { expect, it, vi } from "vitest";
import { preloadRoute } from "./preload-route";

it("shares an in-flight preload and opens synchronously after it finishes", async () => {
  const load = vi.fn(async () => ({ default: () => <p>ready</p> }));
  const { preload, createPage } = preloadRoute(load);
  const first = preload();
  expect(preload()).toBe(first);
  await first;
  const fallback = vi.fn(() => <p>pending</p>);
  const Fallback = fallback;
  const Page = createPage();
  render(<Suspense fallback={<Fallback />}><Page /></Suspense>);
  expect(screen.getByText("ready")).toBeInTheDocument();
  expect(fallback).not.toHaveBeenCalled();
  expect(load).toHaveBeenCalledTimes(1);
});

it("allows navigation to retry a failed speculative import", async () => {
  const load = vi.fn(async () => ({ default: () => <p>ready</p> }))
    .mockRejectedValueOnce(new Error("offline"));
  const { preload, createPage } = preloadRoute(load);
  await expect(preload()).rejects.toThrow("offline");
  const Page = createPage();
  render(<Suspense fallback={<p>pending</p>}><Page /></Suspense>);
  expect(await screen.findByText("ready")).toBeInTheDocument();
  expect(load).toHaveBeenCalledTimes(2);
});

it.each([
  ["/choirs/drive", "返回首页"],
  ["/choirs/drive/scores/score", "返回云盘"],
])("retries a rejected render on immediate re-entry to %s", async (path, back) => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const load = vi.fn(async () => ({ default: () => <p>ready</p> }))
    .mockRejectedValueOnce(new Error("offline"));
  const route = preloadRoute(load);
  try {
    render(<MemoryRouter initialEntries={[path]}><Routes>
      <Route path={path} element={<PreloadedRoute route={route} />} />
      <Route path="*" element={<Link to={path}>enter</Link>} />
    </Routes></MemoryRouter>);
    await screen.findByRole("alert");
    expect(load).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("link", { name: back }));
    fireEvent.click(await screen.findByText("enter"));
    expect(await screen.findByText("ready")).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  } finally { quiet.mockRestore(); }
});
