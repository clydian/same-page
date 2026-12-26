import { expect, test } from "vitest";
import { accessChange, type Access } from "./assistant-access";

const model = "gpt-6-luna";
const current: Access = {
  vault: "same-membership",
  proof: "initial",
  page: 1,
  models: [model],
  source: "pdf",
  reason: "absent",
  materials: [],
};

test("a new page or another available model does not invalidate an authorized chat", () => {
  expect(accessChange(current, { ...current, page: 2, models: ["gpt-6.1-terra", model] }, model)).toBe(
    "unchanged",
  );
});

test("distinguishes edited notes and retired models from a lost membership", () => {
  const edited = { ...current, proof: "new" };
  expect(accessChange(current, edited, model)).toBe("sourcesChanged");
  expect(accessChange(current, { ...current, models: ["gpt-6.1-terra"] }, model)).toBe("modelChanged");
  for (const vault of [undefined, "other-membership"]) {
    expect(accessChange(current, { ...edited, vault }, model)).toBe("denied");
  }
  expect(accessChange(current, { ...current, proof: undefined }, model)).toBe("denied");
});

test("pausing Terra keeps the chat without allowing a send or bypassing changed evidence", () => {
  const terra = "gpt-6.1-terra";
  const enabled: Access = { ...current, models: [model, terra] };
  expect(accessChange(enabled, current, terra)).toBe("paused");
  expect(accessChange(enabled, { ...current, proof: "new" }, terra)).toBe("sourcesChanged");
  expect(accessChange(current, enabled, terra)).toBe("unchanged");
});
