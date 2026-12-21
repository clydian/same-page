import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { appTransition } from "../worker/website";

it("answers the installed client's update request only after two safe votes and checks the channel again on retry", async () => {
  const url = new URL("https://same-page.test/sw.js");
  const script = appTransition(url, true);
  let current = script;
  let editing = true;
  let round = 0;
  const source = { id: "about", url: new URL("/about", url).href,
    postMessage: (_, [port]) => port.postMessage(true) };
  const reader = { id: "reader", url: new URL("/choirs/1/score", url).href,
    postMessage: (_, [port]) => port.postMessage(++round !== 2 || !editing) };
  const listeners = {};
  const self = {
    location: url, skipWaiting: vi.fn(), registration: { unregister: vi.fn() },
    clients: { matchAll: async () => [source, reader, { id: "site", url: new URL("/pricing", url).href }] },
    addEventListener(type, handler) { listeners[type] = handler; },
  };
  runInNewContext(await script.text(), { self, URL, MessageChannel, setTimeout, clearTimeout, AbortSignal, fetch: async () => current });
  const request = () => new Promise(resolve => listeners.message({
    source, data: { type: "SAME_PAGE_SAFE_UPDATE", requested: true },
    ports: [{ postMessage: resolve }], waitUntil: promise => promise,
  }));
  expect(await request()).toEqual({ safe: false });
  editing = false;
  current = new Response("ordinary worker");
  expect(await request()).toEqual({ safe: false, reason: "stale" });
  expect(self.skipWaiting).not.toHaveBeenCalled();
  current = script;
  expect(await request()).toEqual({ safe: true });
  expect(self.skipWaiting).toHaveBeenCalledTimes(1);
  expect(self.registration.unregister).not.toHaveBeenCalled();
  listeners.activate({ waitUntil: promise => promise });
  expect(self.registration.unregister).toHaveBeenCalledTimes(1);
});
