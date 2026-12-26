import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MaterialEditor, MaterialScorePicker } from "./material-editor";

it("keeps selection order across searches and retries only unconfirmed references", () => {
  const folderId = crypto.randomUUID();
  const score = {
    id: "score", choirId: "drive", fileName: "排练谱.pdf", updatedAt: 1,
    currentVersion: { id: "version", versionNumber: 1, sizeBytes: 1, sha256: "hash", etag: "etag", pageCount: 1, createdAt: 1 },
  };
  const save = vi.fn().mockResolvedValue(undefined);
  render(<MaterialScorePicker folderId={folderId} items={[]} scores={[score, { ...score, id: "other", fileName: "开场.pdf" }]}
    busy={false} writable error={null} onClose={() => {}} onSave={save} />);

  fireEvent.click(screen.getByRole("checkbox", { name: "排练谱" }));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "开场" } });
  expect(screen.queryByRole("checkbox", { name: "排练谱" })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "开场" }));
  fireEvent.click(screen.getByRole("button", { name: "已选 2" }));
  const [firstBox, secondBox] = screen.getAllByRole("checkbox");
  expect(firstBox).toHaveAccessibleName("排练谱");
  expect(secondBox).toHaveAccessibleName("开场");
  fireEvent.click(secondBox);
  expect(firstBox).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "全部乐谱" }));
  expect(screen.getByRole("searchbox")).toHaveValue("开场");
  fireEvent.click(screen.getByRole("checkbox", { name: "开场" }));
  fireEvent.click(screen.getByRole("button", { name: "添加 2 份" }));
  const [first, second] = save.mock.calls[0];
  expect(JSON.parse(first.body)).toEqual({ id: first.entryId, parentId: folderId, kind: "score", scoreId: score.id });
  expect(JSON.parse(second.body).scoreId).toBe("other");
  expect(second.entryId).not.toBe(first.entryId);

  act(() => first.onSaved());
  expect(screen.getByRole("checkbox", { name: /排练谱/ })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "添加 1 份" }));
  expect(save.mock.calls[1]).toMatchObject([{ body: second.body }]);
});

it("keeps the opened version and draft until the user loads the latest material", async () => {
  const edit = { id: crypto.randomUUID(), parentId: null, kind: "text" as const, name: "排练", text: "14 点",
    url: null, scoreId: null, sizeBytes: 0, updatedAt: 1 };
  const latest = { ...edit, text: "16 点", updatedAt: 2 };
  const onSave = vi.fn().mockResolvedValue(undefined);
  const props = { kind: edit.kind, busy: false, writable: true, error: null, onClose: () => {}, onSave };
  const view = render(<MaterialEditor {...props} edit={edit} />);
  const body = screen.getByRole("textbox", { name: "正文" });
  fireEvent.change(body, { target: { value: "14 点带谱架" } });
  view.rerender(<MaterialEditor {...props} edit={latest} />);
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(JSON.parse(onSave.mock.calls[0][0].body)).toMatchObject({ text: "14 点带谱架", expectedUpdatedAt: 1 });

  view.rerender(<MaterialEditor {...props} edit={latest} error="资料已更改" onReload={async () => latest} />);
  expect(body).toHaveValue("14 点带谱架");
  fireEvent.click(screen.getByRole("button", { name: "加载最新版" }));
  await screen.findByText("未保存的草稿");
  expect(body).toHaveValue("16 点");
  expect(screen.getByText("14 点带谱架")).toBeInTheDocument();
  view.rerender(<MaterialEditor {...props} edit={latest} />);
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(JSON.parse(onSave.mock.calls[1][0].body)).toMatchObject({ text: "16 点", expectedUpdatedAt: 2 });
});
