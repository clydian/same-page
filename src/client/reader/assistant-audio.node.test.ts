import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { renderExcerpt } from "./assistant-audio";

test("the piano produces finite audio through the last measure, including later attacks", () => {
  const font = readFileSync(new URL("./soundfont/sonivox.sf2", import.meta.resolve("@coderline/alphatab")));
  const bars = ["1", "2"].map((number) => ({
    number,
    quarters: 2,
    meter: "2/4",
    divisions: 1,
    fifths: 0,
    notes: [60, 64].map((midi, onset) => ({
      part: "P1",
      staff: "1",
      voice: "1",
      midi,
      name: onset ? "E4" : "C4",
      onset,
      duration: 1,
    })),
  }));
  const { backing, duration } = renderExcerpt(bars, "P1.1.1", 120, font);
  expect(duration).toBe(2);
  for (let beat = 0; beat < 4; beat++) {
    const samples = backing.render(500)!.samples;
    expect(samples.every(Number.isFinite)).toBe(true);
    expect(samples.some((value) => Math.abs(value) > 0.005)).toBe(true);
  }
});
