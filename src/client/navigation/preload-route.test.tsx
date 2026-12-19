import { render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { expect, it, vi } from "vitest";
import { preloadRoute } from "./preload-route";

it("shares an in-flight preload and opens synchronously after it finishes", async () => {
  const load = vi.fn(async () => ({ default: () => <p>ready</p> }));
  const { preload, Page } = preloadRoute(load);
  const first = preload();
  expect(preload()).toBe(first);
  await first;
  const fallback = vi.fn(() => <p>pending</p>);
  const Fallback = fallback;
  render(<Suspense fallback={<Fallback />}><Page /></Suspense>);
  expect(screen.getByText("ready")).toBeInTheDocument();
  expect(fallback).not.toHaveBeenCalled();
  expect(load).toHaveBeenCalledTimes(1);
});

it("allows navigation to retry a failed speculative import", async () => {
  const load = vi.fn(async () => ({ default: () => <p>ready</p> }))
    .mockRejectedValueOnce(new Error("offline"));
  const { preload, Page } = preloadRoute(load);
  await expect(preload()).rejects.toThrow("offline");
  render(<Suspense fallback={<p>pending</p>}><Page /></Suspense>);
  expect(await screen.findByText("ready")).toBeInTheDocument();
  expect(load).toHaveBeenCalledTimes(2);
});
