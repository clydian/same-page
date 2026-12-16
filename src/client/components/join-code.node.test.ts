import { describe, expect, it } from "vitest";

import { parseJoinCodeInput } from "./join-code";

describe("join code parsing", () => {
  it("accepts case and known presentation separators without changing the draft", () => {
    expect(parseJoinCodeInput("ab cd – efgh")).toEqual({ code: "ABCDEFGH", error: null, length: 8 });
    expect(parseJoinCodeInput("ab23")).toEqual({ code: null, error: null, length: 4 });
  });

  it.each(["ABIO2345", "AB012345", "你好234567", "ABCDEFGHJKLM", "AB_CD234", "ß234567"])("rejects the complete invalid draft %s instead of shortening it", value => {
    const parsed = parseJoinCodeInput(value);
    expect(parsed.code).toBeNull();
    expect(parsed.error).not.toBeNull();
  });
});
