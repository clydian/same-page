import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router-dom";
import { useState, type ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { AttachmentEntry } from "./attachment-entry";
import { RouteContent } from "../../components/route-content";
import { NavigationProvider } from "../../navigation/navigation";
import { clearDiagnostics, exportDiagnostics } from "../../diagnostics/diagnostics";
import type { ScoreSummary } from "../../../shared/scores";

vi.mock("./pdf-preview", () => { throw new TypeError("private module URL must not escape"); });
const failures = vi.hoisted(() => ({ dialog: false }));
vi.mock("./attachment-dialog", async (importOriginal) => {
  const { default: Dialog } = await importOriginal<typeof import("./attachment-dialog")>();
  return { default: (props: ComponentProps<typeof Dialog>) => {
    if (failures.dialog) throw new TypeError("attachment dialog render failed");
    return <Dialog {...props} />;
  } };
});
vi.mock("./markdown-editor", () => ({ default: () => { throw new TypeError("Markdown editor render failed"); } }));
afterEach(() => { failures.dialog = false; vi.restoreAllMocks(); });
const score: ScoreSummary = { id: "score", choirId: "love", fileName: "舟中晓望.pdf", updatedAt: 1, currentVersion: { id: "v", versionNumber: 1, sizeBytes: 10, sha256: "a".repeat(64), etag: "v", pageCount: 1, createdAt: 1 } };
function setup(preview = false) {
  function Drive() {
    const [open, setOpen] = useState(true);
    return <><h1>爱情</h1>{open && <AttachmentEntry selection={preview ? { action: "open", score, attachment: { id: "pdf", scoreId: "score", name: "歌词.pdf", kind: "pdf", url: null, sizeBytes: 10, revision: 1, updatedAt: 1, trashExpiresAt: null } } : { action: "add", score }} choirId="love" ownerKey="user:one" writable canModify onClose={() => setOpen(false)} onChanged={async () => {}} />}</>;
  }
  const router = createMemoryRouter([{ element: <NavigationProvider><Outlet /></NavigationProvider>, children: [
    { path: "/choirs/old", element: <h1>旧云盘</h1> },
    { path: "/choirs/love", element: <RouteContent><Drive /></RouteContent> },
  ] }], { initialEntries: ["/choirs/old", "/choirs/love"], initialIndex: 1 });
  render(<RouterProvider router={router} />); return router;
}
it("opens all five choices and the base PDF upload form without optional module imports", async () => {
  setup();
  for (const name of ["可播放乐谱", "音频", "PDF", "文档（仅 .md）", "链接"]) expect(screen.getByRole("button", { name })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "PDF" }));
  expect(screen.getByLabelText("选择附件文件")).toHaveAttribute("accept", ".pdf");
  fireEvent.click(screen.getByRole("button", { name: "返回附件类型" }));
  expect(await screen.findByRole("dialog", { name: "添加附件" })).toBeInTheDocument();
});
it("can leave both the save prompt and the underlying link form while the server response is pending", async () => {
  let finish!: (response: Response) => void;
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  setup();
  const click = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
  await click("链接");
  fireEvent.change(screen.getByLabelText("网址"), { target: { value: "https://example.org/" } });
  await click("关闭");
  await click("保存并返回");
  await click("停止等待");
  expect(screen.getByLabelText("网址")).toHaveValue("https://example.org/");
  expect(screen.getByRole("button", { name: "添加" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "核对保存结果" })).toBeEnabled();
  await click("关闭");
  await act(async () => { finish(new Response(null, { status: 204 })); });
  await click("放弃本地草稿并离开");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(request).toHaveBeenCalledOnce();
});

it("contains an optional preview module failure and system Back closes only the attachment", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  clearDiagnostics();
  try {
    const router = setup(true);
    expect(await screen.findByRole("alert")).toHaveTextContent("附件暂时无法打开");
    expect(screen.getByRole("link", { name: "检查更新" })).toHaveAttribute("href", "/about");
    expect(screen.getByRole("heading", { name: "爱情", hidden: true })).toBeInTheDocument();
    const diagnostics = exportDiagnostics();
    expect(diagnostics).toContain("attachment-entry"); expect(diagnostics).not.toContain("private module URL");
    await act(() => router.navigate(-1));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(router.state.location.pathname).toBe("/choirs/love");
  } finally { error.mockRestore(); }
});

it.each(["dialog", "editor"] as const)("keeps the attachment recovery actions after a %s render failure", async (scope) => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  clearDiagnostics();
  failures.dialog = scope === "dialog";
  setup();

  if (scope === "dialog") {
    fireEvent.click(screen.getByRole("button", { name: "PDF" }));
    expect(await screen.findByRole("dialog", { name: "打开附件" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("附件暂时无法打开");
    fireEvent.click(screen.getByRole("button", { name: "返回附件类型" }));
    failures.dialog = false;
    fireEvent.click(await screen.findByRole("button", { name: "PDF" }));
    expect(screen.getByLabelText("选择附件文件")).toBeInTheDocument();
  } else {
    fireEvent.click(screen.getByRole("button", { name: "文档（仅 .md）" }));
    fireEvent.click(screen.getByRole("button", { name: "直接编写" }));
    const name = await screen.findByRole("textbox", { name: "文件名" });
    fireEvent.change(name, { target: { value: "排练记录.md" } });
    fireEvent.click(await screen.findByRole("button", { name: "使用纯文本编辑" }));
    expect(screen.getByRole("textbox", { name: "文件名" })).toBe(name);
    expect(name).toHaveValue("排练记录.md");
    expect(screen.getByRole("textbox", { name: "Markdown 正文" })).toBeEnabled();
  }

  const records: { step?: string }[] = JSON.parse(exportDiagnostics()).records;
  expect(records.filter(record => record.step === "attachment-entry")).toEqual([
    expect.objectContaining({ operation: "drive", category: "internal", stage: "decode", errorType: "TypeError" }),
  ]);
});
