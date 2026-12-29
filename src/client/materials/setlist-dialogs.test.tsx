import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SetlistOfflineDialog } from "./setlist-dialogs";

const items = ["opening", "encore"].map(id => ({
  id, parentId: "show", kind: "score" as const, scoreId: "score", name: "返场.pdf",
  text: null, url: null, sizeBytes: 0, updatedAt: 1,
}));
vi.mock("./materials-cache", () => ({
  readMaterialDirectory: async () => ({ ancestors: [{ isSetlist: true }], items }),
}));
vi.mock("../offline/offline-score-verification", () => ({
  findVerifiedOfflineScore: async () => ({ versionId: "v1" }),
}));

it("withdraws completion when a refreshed setlist points to a newer PDF without changing its order", async () => {
  function dialog(id: string) {
    const score = {
      id: "score", choirId: "drive", fileName: "返场.pdf", updatedAt: 1,
      currentVersion: { id, versionNumber: 1, sizeBytes: 1, sha256: "hash", etag: "etag", pageCount: 1, createdAt: 1 },
    };
    return <SetlistOfflineDialog userId="singer" choirId="drive" folderId="show" items={items}
      scores={new Map([[score.id, score]])} writable onClose={vi.fn()} />;
  }
  const view = render(dialog("v1"));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await screen.findByRole("button", { name: "完成" });
  view.rerender(dialog("v2"));
  expect(screen.queryByRole("button", { name: "完成" })).toBeNull();
  expect(screen.getByText(/1 份乐谱有更新，旧版仍可离线打开/)).toBeVisible();
  expect(screen.getByRole("listitem")).toHaveTextContent("返场");
  expect(screen.getByRole("button", { name: "保存新版" })).toBeEnabled();
});
