import { expect, test } from "vitest";
import { BASIC_COMPONENTS } from "@a2ui/web_core/catalogs/basic/v1";
import { surface } from "./assistant-catalog";

const path = (key: string) => ({ "@path": "/" + key });
const components = [
  { id: "root", component: "Column", children: ["row", "card", "modal", "line", "tabs", "list"] },
  { id: "row", component: "Row", children: ["icon", "title"] },
  { id: "icon", component: "Icon", name: "info" },
  { id: "title", component: "Text", text: "节奏" },
  { id: "card", component: "Card", child: "picture" },
  { id: "picture", component: "Image", url: "selection" },
  { id: "modal", component: "Modal", trigger: "open", content: "film" },
  { id: "open", component: "Text", text: "数拍" },
  { id: "film", component: "Video", url: "localVideo" },
  { id: "line", component: "Divider" },
  {
    id: "tabs",
    component: "Tabs",
    tabs: [
      { title: "听", child: "tone" },
      { title: "写", child: "notes" },
    ],
  },
  { id: "tone", component: "AudioPlayer", url: "scoreAudio" },
  { id: "notes", component: "TextField", label: "笔记", value: path("note") },
  { id: "list", component: "List", children: ["done", "topic", "tempo", "time", "draft"] },
  { id: "done", component: "CheckBox", label: "已练", value: path("checked") },
  {
    id: "topic",
    component: "ChoicePicker",
    options: [{ label: "节奏", value: "节奏" }],
    value: path("topics"),
  },
  { id: "tempo", component: "Slider", max: 150, value: path("speed") },
  { id: "time", component: "DateTimeInput", enableTime: true, value: path("when") },
  {
    id: "draft",
    component: "Button",
    child: "label",
    action: { event: { name: "draft", context: { note: path("note") } } },
  },
  { id: "label", component: "Text", text: "填入追问" },
];
const dataModel = { note: "", checked: false, topics: [], speed: 80, when: "" };
test("one reader tree accepts the complete Basic v1 catalog and repeated Text", () => {
  const layout = surface.parse({ components, dataModel });
  expect(new Set(layout.components.map((c) => c.component))).toEqual(
    new Set(BASIC_COMPONENTS.map((c) => c.name)),
  );
});
test("reject external media, capabilities, invalid paths and non-tree references", () => {
  for (const change of [
    { id: "picture", url: "https://example.org/" },
    { id: "film", posterUrl: "//example.org" },
    { id: "tone", url: path("note") },
    { id: "label", text: { "@call": "openUrl", args: { url: "https://example.org" } } },
    { id: "draft", action: { event: { name: "send" } } },
    { id: "time", value: path("__proto__") },
    { id: "done", value: path("speed") },
    { id: "card", child: "root" },
    { id: "card", metadata: {} },
    { id: "row", children: ["title", "title"] },
  ])
    expect(
      surface.safeParse({
        components: components.map((c) => (c.id === change.id ? { ...c, ...change } : c)),
        dataModel,
      }).success,
    ).toBe(false);
});
