import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TrashContents } from "./trash-contents";
const file = { id: "old", scoreId: "score", fileName: "排练.pdf", sizeBytes: 100, pageCount: 2, replacedAt: 123, trashExpiresAt: Date.now() + 86400000 };
afterEach(() => vi.unstubAllGlobals());
function trashList(url: RequestInfo | URL, pdf: () => Response) {
  if (String(url).endsWith("pdf-trash")) return pdf();
  if (String(url).endsWith("attachments/trash")) return Response.json({ attachments: [] });
  return Response.json({ scores: [], storage: { usedBytes: 0, limitBytes: 1000 } });
}
it("restores an old PDF with a new name and leaves the current score alone", async () => {
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => init?.method === "POST" ? Response.json({ scoreId: "restored" }) : trashList(url, () => Response.json({ files: [file] })));
  vi.stubGlobal("fetch", fetch);
  const complete = vi.fn();
  render(<TrashContents userId="user" choirId="drive" onRestored={complete} />);
  fireEvent.click(await screen.findByRole("button", { name: "恢复为独立乐谱" }));
  expect(screen.getByLabelText("恢复后的文件名")).toHaveValue("排练（恢复）");
  expect(screen.queryByText("回收站为空。")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "确认恢复" }));
  await waitFor(() => expect(complete).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenCalledWith("/api/choirs/drive/pdf-trash/old/restore", expect.objectContaining({
    body: JSON.stringify({ fileName: "排练（恢复）.pdf", expectedReplacedAt: 123 }),
  }));
  expect(screen.queryByText("排练")).not.toBeInTheDocument();
});
it("preserves the recovery name on filename conflict", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => init?.method === "POST"
    ? Response.json({ error: "filename_conflict" }, { status: 409 }) : trashList(url, () => Response.json({ files: [file] }))));
  render(<TrashContents userId="user" choirId="drive" onRestored={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "恢复为独立乐谱" }));
  fireEvent.change(screen.getByLabelText("恢复后的文件名"), { target: { value: "重复名称" } });
  fireEvent.click(screen.getByRole("button", { name: "确认恢复" }));
  await screen.findByText(/文件库已有同名文件/);
  expect(screen.getByLabelText("恢复后的文件名")).toHaveValue("重复名称");
});
it("fences a delayed restoration after authority loss and drops denied rows", async () => {
  let denied = false;
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") return new Promise<Response>(resolve => { finish = resolve; });
    return trashList(url, () => denied ? new Response(null, { status: 403 }) : Response.json({ files: [file] }));
  }));
  const complete = vi.fn();
  const props = { userId: "user", choirId: "drive", onRestored: complete };
  const view = render(<TrashContents {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "恢复为独立乐谱" }));
  fireEvent.click(screen.getByRole("button", { name: "确认恢复" }));
  view.rerender(<TrashContents {...props} writable={false} />);
  denied = true;
  view.rerender(<TrashContents {...props} />);
  await screen.findByText(/你没有操作此设置的权限/);
  await act(async () => finish(Response.json({ scoreId: "restored" })));
  expect(complete).not.toHaveBeenCalled();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});

it("identifies the same-day PDF in the list and the restore confirmation", async () => {
  const second = { ...file, id: "second", pageCount: 8, replacedAt: 3600123, trashExpiresAt: file.trashExpiresAt - 1000 };
  vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL) => trashList(url, () => Response.json({ files: [file, second] }))));
  render(<TrashContents userId="user" choirId="drive" onRestored={() => {}} />);
  const rows = await screen.findAllByRole("listitem");
  expect(rows[0]).toHaveTextContent(/旧 PDF · 8 页 · .*\d+:\d+/);
  expect(rows[1]).toHaveTextContent(/旧 PDF · 2 页/);
  fireEvent.click(within(rows[0]).getByRole("button", { name: "恢复为独立乐谱" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent(/排练 · 旧 PDF · 8 页/);
  expect(dialog).toHaveTextContent("不覆盖当前 PDF，不复制笔记和附件");
});
