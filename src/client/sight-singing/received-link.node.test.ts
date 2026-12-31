import { expect, it } from "vitest";
import { practicePath } from "./question-link";
import { receivedPracticePath } from "./received-link";

const origin = "https://samepage.clyapps.com";
const path = practicePath("choir-1", "rhythm", "exercise-2");
const singing = practicePath("choir-2", "sight-singing", "exercise-3");
const link = origin + "/app" + path;

it("extracts only the practice path, including repeated and legacy links", () => {
  expect(receivedPracticePath([link, "练习\n" + link, "标题"], origin)).toBe(path);
  expect(receivedPracticePath(["标题", origin + singing], "https://samepage-alt.clyapps.com")).toBe(singing);
});

it("accepts a single practice link in Chinese text without carrying its punctuation", () => {
  expect(receivedPracticePath([`今晚练习：${link}。`], origin)).toBe(path);
  expect(receivedPracticePath([`（${origin}/app${singing}）`], origin)).toBe(singing);
});

it("rejects ambiguous shares, lookalike hosts and additional navigation data", () => {
  for (const input of [
    "https://samepage.clyapps.com.example.org" + path,
    "https://user@samepage.clyapps.com" + path,
    origin + "/login/.." + path,
    origin + "/app/login?returnTo=" + path,
    link + "&question=other", link + "#private", link + "%2Fother",
    link + " " + link + "-other",
    `${link} 另一题：（${link}-other）`,
    `${link} 参考：https://example.org/。`,
    `${link} （//example.org/）`,
    `javascript:alert(1) （${link}）`,
    `https://example.org/?next=（${link}）`,
    `今晚练习：${link}&next=other。`,
    `（https://user@samepage.clyapps.com${path}）`,
  ]) expect(receivedPracticePath([input], origin), input).toBeUndefined();
});
