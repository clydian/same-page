import { expect, it } from "vitest";
import { verifyClientScripts } from "./client-script-budget.ts";

it("counts shared code once and rejects transitive score engine imports and oversized entries", () => {
  const app = "assets/index-test.js";
  const engine = "assets/musicxml-engine-test.js";
  const chunk = (fileName, imports = []) => ({
    type: "chunk", fileName, imports, isEntry: fileName === app, code: "x", moduleIds: [],
  });
  const bundle = {
    [app]: chunk(app, ["shared"]),
    shared: chunk("shared", [app]),
    route: { ...chunk("route", ["shared", "audio"]), moduleIds: ["/metronome/metronome-page.tsx"] },
    audio: chunk("audio"),
    [engine]: chunk(engine),
  };
  expect(verifyClientScripts(bundle)).toEqual({ app: 2, metronome: 4 });
  bundle.audio.imports.push(engine);
  expect(() => verifyClientScripts(bundle)).toThrow("loads the score engine");
  bundle.audio.imports.pop();
  bundle[app].code = "x".repeat(1_330_000);
  expect(() => verifyClientScripts(bundle)).toThrow("budget exceeded");
});
