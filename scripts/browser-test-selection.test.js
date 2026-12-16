import { readdirSync } from "node:fs";
import { expect, it } from "vitest";
import { partitionSmokeTests, selectBrowserTests } from "./browser-test-selection.mjs";

it("selects complete and audited library scopes, independent of directory order", () => {
  for (const [suite, directory] of [["visual", "visual-report"], ["smoke", "browser-tests"]]) {
    const entries = readdirSync(directory);
    for (const group of ["all", "library"]) {
      const count = suite === "smoke" && group === "library" ? 2 : 4;
      const files = selectBrowserTests({ suite, group, entries, shard: `1/${count}` });
      expect(files).toEqual(selectBrowserTests({ suite, group, entries: [...entries].reverse(), shard: `${count}/${count}` }));
      if (group === "all") expect(files).toEqual(entries.filter(file => file.endsWith(".test.mjs")).sort());
    }
  }
});

it("partitions both browser suites without gaps; new tests default to the gate", () => {
  for (const [suite, dir] of [["visual", "visual-report"], ["smoke", "browser-tests"]]) {
    const entries = readdirSync(dir);
    const all = selectBrowserTests({ suite, entries });
    const gate = selectBrowserTests({ suite, group: "gate", entries });
    const extended = selectBrowserTests({ suite, group: "extended", entries });
    expect([...gate, ...extended].sort()).toEqual(all);
    expect(gate.some(file => extended.includes(file))).toBe(false);
    expect(selectBrowserTests({ suite, group: "gate", entries: [...entries, "new.test.mjs"] })).toContain("new.test.mjs");
    expect(() => selectBrowserTests({ suite, group: "gate", entries: entries.filter(x => x !== extended[0]) })).toThrow();
  }
});

it("blocks on keyboard admission regressions while deferring the alternate layout matrix", () => {
  const entries = readdirSync("visual-report");
  const gate = selectBrowserTests({ suite: "visual", group: "gate", entries });
  const extended = selectBrowserTests({ suite: "visual", group: "extended", entries });
  expect(gate).toEqual(expect.arrayContaining(["auth-keyboard.test.mjs", "join-keyboard.test.mjs"]));
  expect(extended).toContain("join-keyboard-extended.test.mjs");
  expect(gate).not.toContain("join-keyboard-extended.test.mjs");
  expect(selectBrowserTests({ suite: "visual", group: "library", entries })).toContain("join-keyboard.test.mjs");
});

it("partitions the real smoke inventory once, including unknown costs", () => {
  const files = selectBrowserTests({ suite: "smoke", entries: [...readdirSync("browser-tests"), "new.test.mjs"] });
  for (const count of [2, 4]) {
    const shards = Array.from({ length: count }, (_, i) => partitionSmokeTests(files, `${i + 1}/${count}`));
    expect(shards.flat().sort()).toEqual(files);
    expect(shards.every(shard => shard.length)).toBe(true);
  }
});

it("rejects invalid requests, missing library files and empty shards", () => {
  const entries = readdirSync("browser-tests");
  const emptyShard = `1/${entries.filter(file => file.endsWith(".test.mjs")).length + 1}`;
  for (const shard of ["0/2", "3/2", "1/0", "1/2extra", "1/2/3", "1/99999999999999999", emptyShard]) {
    expect(() => selectBrowserTests({ suite: "smoke", entries, shard })).toThrow();
  }
  expect(() => selectBrowserTests({ suite: "unknown", entries })).toThrow();
  expect(() => selectBrowserTests({ suite: "smoke", group: "unknown", entries })).toThrow();
  expect(() => selectBrowserTests({ suite: "smoke", entries: [] })).toThrow();
  expect(() => selectBrowserTests({ suite: "smoke", group: "library", entries: ["storage-smoke.test.mjs"] })).toThrow();
});
