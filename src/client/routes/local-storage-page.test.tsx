import { Blob as NodeBlob } from "node:buffer";
import * as localFiles from "../offline/local-files";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { activateVerifiedOfflineScore, localDatabase } from "../platform/local-database";
import { authenticatedLocalOwnerKey, resolveLocalWorkspace } from "../platform/local-workspace";
import { localFileInventory } from "../offline/local-files";
import LocalStoragePage from "./local-storage-page";
import { NavigationProvider } from "../navigation/navigation";

beforeEach(async () => { vi.stubGlobal("Blob", NodeBlob); await localDatabase.open(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
it("offers cancellation then clears this device's file and updates its space", async () => {
  const workspace = await resolveLocalWorkspace({ authenticatedUserId: "storage-user", choirId: "drive", scoreId: "score" });
  await activateVerifiedOfflineScore({ ...workspace, key: "stored-file", versionId: "v1", fileName: "排练.pdf", sha256: "a".repeat(64), pageCount: 1, blob: new Blob([new Uint8Array(1024)]), annotationSnapshot: { layers: [], annotations: [], cursor: 0, verifiedAt: 1 } });
  await localDatabase.offlineScores.put({ ...workspace, key: "older-file", versionId: "v0", fileName: "排练.pdf", sha256: "b".repeat(64), pageCount: 1, blob: new Blob([new Uint8Array(2048)]), active: 0, verifiedAt: 1 });
  const xmlKey = JSON.stringify(["offline-musicxml", workspace.ownerKey, "drive", "score", "xml", 1]);
  await localDatabase.system.put({ key: xmlKey, value: "{}", blob: new Blob([new Uint8Array(4096)]) });
  render(<MemoryRouter initialEntries={["/choirs/drive/storage"]}><NavigationProvider><Routes><Route path="/choirs/:choirId/storage" element={<LocalStoragePage />} /></Routes></NavigationProvider></MemoryRouter>);
  expect(await screen.findByText(/2 个 PDF 版本/)).toBeInTheDocument();
  expect(screen.getAllByText("7.0 KB")).toHaveLength(2);
  fireEvent.click(await screen.findByRole("button", { name: "移除离线副本" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("无法离线打开");
  expect(screen.getByRole("dialog")).toHaveTextContent("7.0 KB · 2 个 PDF 版本 · MusicXML");
  expect(screen.getByRole("dialog")).toHaveTextContent("保留云端文件、草稿和待同步修改");
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect((await localFileInventory("drive", "storage-user")).items).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "移除离线副本" }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "确认清理" })); });
  expect(await screen.findByText(/已释放 /)).toBeInTheDocument();
  expect((await localFileInventory("drive", "storage-user")).items).toEqual([]);
  expect(await localDatabase.offlineScores.count()).toBe(0);
  expect(await localDatabase.system.get(xmlKey)).toBeUndefined();
  await waitFor(() => expect(screen.queryByRole("button", { name: "移除离线副本" })).not.toBeInTheDocument());
});

it("keeps failed files and retries only unfinished batch cleanup", async () => {
  for (const scoreId of ["first", "second"]) {
    const workspace = await resolveLocalWorkspace({ authenticatedUserId: "batch-user", choirId: "batch", scoreId });
    if (scoreId === "first") {
      await activateVerifiedOfflineScore({ ...workspace, key: scoreId, versionId: "v1", fileName: `${scoreId}.pdf`, sha256: "a".repeat(64), pageCount: 1, blob: new Blob([new Uint8Array(1024)]), annotationSnapshot: { layers: [], annotations: [], cursor: 0, verifiedAt: 1 } });
    } else {
      await localDatabase.system.put({ key: JSON.stringify(["offline-musicxml", workspace.ownerKey, "batch", scoreId, "xml", 1]),
        value: JSON.stringify({ scoreName: "XML-only" }), blob: new Blob([new Uint8Array(512)]) });
    }
  }
  const realClear = localFiles.clearLocalFiles;
  let fail = true;
  const clear = vi.spyOn(localFiles, "clearLocalFiles").mockImplementation(scope => {
    if (scope.scoreId === "second" && fail) { fail = false; return Promise.reject(new Error("storage unavailable")); }
    return realClear(scope);
  });
  render(<MemoryRouter initialEntries={["/choirs/batch/storage"]}><NavigationProvider><Routes><Route path="/choirs/:choirId/storage" element={<LocalStoragePage />} /></Routes></NavigationProvider></MemoryRouter>);
  expect(await screen.findByRole("link", { name: "XML-only" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "选择" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "全选" }));
  fireEvent.click(screen.getByRole("button", { name: "移除离线副本" }));
  fireEvent.click(screen.getByRole("button", { name: "确认清理" }));
  await screen.findByText(/1 项未完成/);
  expect((await localFileInventory("batch", "batch-user")).items).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "重试未完成清理" }));
  fireEvent.click(screen.getByRole("button", { name: "确认清理" }));
  await screen.findByText(/已释放 /);
  expect((await localFileInventory("batch", "batch-user")).items).toEqual([]);
  expect(clear.mock.calls.map(([scope]) => scope.scoreId)).toEqual(["first", "second", "second"]);
});

it("sorts across types and limits selection to the filtered rows", async () => {
  const scope = { ownerKey: authenticatedLocalOwnerKey("storage-user"), choirId: "drive" };
  vi.spyOn(localFiles, "localFileInventory").mockResolvedValue({ items: [
    { kind: "scores", name: "排练", size: 2048, scope: { ...scope, scoreId: "score" } },
    { kind: "materials", name: "录音", size: 8192, scope: { ...scope, scoreId: "recording" } },
    { kind: "practice", name: "讲义", size: 1024, scope: { ...scope, scoreId: "exercise" } },
    { kind: "materials", name: "讲义", size: 1024, scope: { ...scope, scoreId: "text" } },
  ] });
  const clear = vi.spyOn(localFiles, "clearLocalFiles").mockResolvedValue(1024);
  render(<MemoryRouter initialEntries={["/choirs/drive/storage"]}><NavigationProvider><Routes><Route path="/choirs/:choirId/storage" element={<LocalStoragePage />} /></Routes></NavigationProvider></MemoryRouter>);
  const rows = await screen.findAllByRole("listitem");
  expect(rows[0]).toHaveTextContent("录音");
  expect(rows[0]).not.toHaveTextContent("资料");
  expect(screen.getByText("讲义 · 练习")).toBeVisible();
  expect(screen.getByText("讲义 · 资料")).toBeVisible();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "materials" } });
  expect(screen.getByText("9.0 KB")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "选择" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "讲义" }));
  fireEvent.click(screen.getByRole("button", { name: "移除离线副本" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("移除 讲义 的离线副本");
  fireEvent.click(screen.getByRole("button", { name: "确认清理" }));
  await waitFor(() => expect(clear).toHaveBeenCalledExactlyOnceWith({ ...scope, scoreId: "text" }));
});
