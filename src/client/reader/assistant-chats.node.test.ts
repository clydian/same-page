import { expect, test } from "vitest";
import { planTurn, type Turn } from "./assistant-chats";

test("a retry uses only the original page, image and preceding evidence, across page turns", () => {
  const first: Turn = {
    page: 1,
    scorePage: 3,
    question: "opening",
    used: [],
    bars: null,
    answer: { basis: "visual", blocks: [{ type: "Text", text: "two phrases" }] },
  };
  const failed: Turn = { page: 2, question: "A", failed: "timeout", used: [], bars: null };
  const draft = { page: 4, question: "B", image: "next photo" };
  const turns = [first, failed, { ...first, question: "later" }];
  const retry = planTurn(turns, draft, failed);
  expect(retry?.turn).toMatchObject({ question: "A", page: 2, attached: false, image: undefined });
  expect(retry?.history).toEqual([
    { question: "[asked on PDF page 1; viewed PDF page 3] opening", summary: "two phrases" },
  ]);
  expect(planTurn(turns, draft)?.turn).toMatchObject(draft);
  failed.attached = true;
  expect(planTurn(turns, draft, failed)).toBeUndefined();
  failed.image = "original";
  expect(planTurn(turns, draft, failed)?.turn.image).toBe("original");
});
