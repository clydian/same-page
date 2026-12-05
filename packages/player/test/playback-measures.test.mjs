import assert from "node:assert/strict";
import { test } from "node:test";
import { playbackMeasureLabel, playbackMeasureVisits } from "../dist/playback-measures.js";

test("printed measure labels distinguish repeated visits rather than shifted pickup indices", () => {
  assert.deepEqual(playbackMeasureVisits(["0", "1", "2", "1", "2", "3"]).map(playbackMeasureLabel), [
    "第 0 小节", "第 1 小节 · 第 1 次经过", "第 2 小节 · 第 1 次经过",
    "第 1 小节 · 第 2 次经过", "第 2 小节 · 第 2 次经过", "第 3 小节",
  ]);
});
