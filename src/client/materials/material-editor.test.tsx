import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MaterialEditor } from "./material-editor";

it("submits a score reference for the selected score in the open folder", () => {
  const folderId = crypto.randomUUID();
  const score = {
    id: "score", choirId: "drive", fileName: "排练谱.pdf", updatedAt: 1,
    currentVersion: { id: "version", versionNumber: 1, sizeBytes: 1, sha256: "hash", etag: "etag", pageCount: 1, createdAt: 1 },
  };
  const save = vi.fn<(suffix: string, method: string, body: BodyInit) => Promise<void>>().mockResolvedValue(undefined);
  render(<MaterialEditor kind="score" folderId={folderId} scores={[score]} busy={false} writable
    error={null} onClose={() => {}} onSave={save} />);

  fireEvent.change(screen.getByRole("combobox", { name: "选择乐谱" }), { target: { value: score.id } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));

  expect(save).toHaveBeenCalledOnce();
  const [suffix, method, body] = save.mock.calls[0];
  expect({ suffix, method, payload: JSON.parse(String(body)) }).toEqual({
    suffix: "", method: "POST",
    payload: { id: expect.any(String), parentId: folderId, kind: "score", scoreId: score.id },
  });
});

it("keeps the opened version and draft until the user loads the latest material", async () => {
  const edit = { id: crypto.randomUUID(), parentId: null, kind: "text" as const, name: "排练", text: "14 点",
    url: null, scoreId: null, sizeBytes: 0, updatedAt: 1 };
  const latest = { ...edit, text: "16 点", updatedAt: 2 };
  const onSave = vi.fn().mockResolvedValue(undefined);
  const props = { kind: edit.kind, scores: [], busy: false, writable: true, error: null, onClose: () => {}, onSave };
  const view = render(<MaterialEditor {...props} edit={edit} />);
  const body = screen.getByRole("textbox", { name: "正文" });
  fireEvent.change(body, { target: { value: "14 点带谱架" } });
  view.rerender(<MaterialEditor {...props} edit={latest} />);
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(JSON.parse(onSave.mock.calls[0][2])).toMatchObject({ text: "14 点带谱架", expectedUpdatedAt: 1 });

  view.rerender(<MaterialEditor {...props} edit={latest} error="资料已更改" onReload={async () => latest} />);
  expect(body).toHaveValue("14 点带谱架");
  fireEvent.click(screen.getByRole("button", { name: "加载最新版" }));
  await screen.findByText("未保存的草稿");
  expect(body).toHaveValue("16 点");
  expect(screen.getByText("14 点带谱架")).toBeInTheDocument();
  view.rerender(<MaterialEditor {...props} edit={latest} />);
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(JSON.parse(onSave.mock.calls[1][2])).toMatchObject({ text: "16 点", expectedUpdatedAt: 2 });
});
