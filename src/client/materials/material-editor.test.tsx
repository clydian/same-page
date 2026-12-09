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
