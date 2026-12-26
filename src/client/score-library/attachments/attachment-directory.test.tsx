import { act, renderHook, waitFor, render, screen, fireEvent } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { resolveLocalWorkspace, activateAuthenticatedLocalOwner } from "../../platform/local-workspace";
import { localDatabase } from "../../platform/local-database";
import { captureAttachmentDirectoryWrite, prepareAttachmentDirectory, readAttachmentDirectory, refreshLibraryAttachmentDirectories } from "./attachment-directory";
import { rememberDriveAccessRevoked } from "../local-drive-directory";
import { clearPrivateLocalDataAfterLogout } from "../../auth/logout-local-data";
import { useLibraryAttachments } from "./use-library-attachments";
import { AttachmentRows } from "./attachment-list";

const score = { id: "score", choirId: "drive", fileName: "排练.pdf", updatedAt: 1, attachmentCount: 1, currentVersion: { id: "v1", versionNumber: 1, sizeBytes: 100, sha256: "a".repeat(64), etag: "v1", pageCount: 1, createdAt: 1 } };
const audio = { id: "audio", scoreId: score.id, name: "示范.mp3", kind: "audio" as const, url: null, sizeBytes: 50000000, revision: 1, updatedAt: 1, trashExpiresAt: null };
beforeEach(async () => { await localDatabase.open(); });
const signal = () => new AbortController().signal;

it("prepares only metadata and restores the attachment list after remounting offline", async () => {
  const workspace = await resolveLocalWorkspace({ authenticatedUserId: "user", choirId: "drive", scoreId: "score" });
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ attachments: [audio] }));
  try {
    await prepareAttachmentDirectory(workspace, score, signal());
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0][0])).toContain("/attachments?scoreIds=score");
    expect(await localDatabase.offlineScores.count()).toBe(0);
    const first = renderHook(() => useLibraryAttachments("drive", [score], false, "offline", "user:user"));
    await waitFor(() => expect(first.result.current.items).toEqual([audio]));
    first.unmount();
    const reopened = renderHook(() => useLibraryAttachments("drive", [score], false, "restart", "user:user"));
    await waitFor(() => expect(reopened.result.current.statusFor(score.id)).toBe("ready"));
    expect(reopened.result.current.items).toEqual([audio]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally { fetcher.mockRestore(); }
});

it("publishes validated rows before persistence but keeps the refresh pending until it settles", async () => {
  const workspace = await resolveLocalWorkspace({ authenticatedUserId: "user", choirId: "drive", scoreId: "score" });
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ attachments: [audio] }));
  const received = vi.fn();
  const order: string[] = [];
  const put = localDatabase.system.put.bind(localDatabase.system);
  const writes = vi.spyOn(localDatabase.system, "put").mockImplementation((value, key) => {
    if (String(value.key).startsWith('["attachment-directory",')) order.push("write");
    return put(value, key);
  });
  try {
    await refreshLibraryAttachmentDirectories("drive", [score], workspace.ownerKey, signal(), rows => {
      received(rows.get(score.id));
      order.push("visible");
    });
    expect(received).toHaveBeenCalledWith([audio]);
    expect(order).toEqual(["visible", "write"]);
    expect(await readAttachmentDirectory(workspace, score)).toEqual([audio]);
  } finally { writes.mockRestore(); fetcher.mockRestore(); }
});

it("keeps each score's attachment order and empty lists when a library batch reopens offline", async () => {
  const second = { ...score, id: "second" };
  // A summary can still show an attachment count while its directory is empty.
  const empty = { ...score, id: "empty" };
  const nextAudio = { ...audio, id: "next-audio" };
  const secondAudio = { ...audio, id: "second-audio", scoreId: second.id };
  const otherAudio = { ...audio, id: "other-audio", scoreId: "unrequested" };
  const scores = [score, second, empty];
  await activateAuthenticatedLocalOwner("user");
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    attachments: [audio, secondAudio, otherAudio, nextAudio],
  }));
  try {
    const { result, unmount } = renderHook(() => useLibraryAttachments("drive", scores, true, "online", "user:user"));
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.itemsFor(score.id)).toEqual([audio, nextAudio]);
    expect(result.current.itemsFor(second.id)).toEqual([secondAudio]);
    expect(result.current.statusFor(empty.id)).toBe("ready");
    expect(result.current.items).toEqual([audio, nextAudio, secondAudio]);
    unmount();

    const offline = renderHook(() => useLibraryAttachments("drive", scores, false, "offline", "user:user"));
    await waitFor(() => expect(offline.result.current.statusFor(empty.id)).toBe("ready"));
    expect(offline.result.current.itemsFor(empty.id)).toEqual([]);
    expect(offline.result.current.itemsFor(score.id)).toEqual([audio, nextAudio]);
    expect(offline.result.current.itemsFor(second.id)).toEqual([secondAudio]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally { fetcher.mockRestore(); }
});

it.each(["offline preparation", "library refresh"])("%s preserves metadata on transient failure and replaces it on success", async entry => {
  const workspace = await resolveLocalWorkspace({ authenticatedUserId: "user", choirId: "drive", scoreId: "score" });
  const save = await captureAttachmentDirectoryWrite(workspace);
  await save(score, [audio], signal());
  const refresh = () => entry === "offline preparation" ? prepareAttachmentDirectory(workspace, score, signal())
    : refreshLibraryAttachmentDirectories(score.choirId, [score], workspace.ownerKey, signal());
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 503 }));
  try {
    await expect(refresh()).rejects.toThrow();
    expect(await readAttachmentDirectory(workspace, score)).toEqual([audio]);
    fetcher.mockResolvedValue(Response.json({ attachments: [] }));
    await refresh();
    expect(await readAttachmentDirectory(workspace, score)).toEqual([]);
    expect(await readAttachmentDirectory(workspace, { ...score, id: "unknown" })).toBeNull();
  } finally { fetcher.mockRestore(); }
});

it.each(["drive denial", "attachment denial", "library attachment denial", "owner switch", "logout"])("does not resurrect protected metadata after %s", async reason => {
  const workspace = await resolveLocalWorkspace({ authenticatedUserId: "user", choirId: "drive", scoreId: "score" });
  const save = await captureAttachmentDirectoryWrite(workspace);
  await save(score, [audio], signal());
  if (reason === "drive denial") await rememberDriveAccessRevoked(workspace, signal());
  if (reason === "attachment denial" || reason === "library attachment denial") {
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ error: "forbidden" }, { status: 403 }));
    try {
      const refresh = reason === "attachment denial" ? prepareAttachmentDirectory(workspace, score, signal())
        : refreshLibraryAttachmentDirectories(score.choirId, [score], workspace.ownerKey, signal());
      await expect(refresh).rejects.toThrow();
    }
    finally { fetcher.mockRestore(); }
  }
  if (reason === "owner switch") { await activateAuthenticatedLocalOwner("other"); await activateAuthenticatedLocalOwner("user"); }
  if (reason === "logout") { await clearPrivateLocalDataAfterLogout(); await activateAuthenticatedLocalOwner("user"); }
  await act(async () => { await save(score, [audio], signal()).catch(() => undefined); });
  if (reason === "owner switch") {
    const other = await resolveLocalWorkspace({ authenticatedUserId: "other", choirId: "drive", scoreId: "score" });
    expect(await readAttachmentDirectory(other, score)).toBeNull();
  } else expect(await readAttachmentDirectory(workspace, score)).toBeNull();
});

it("keeps offline attachment rows quiet and gives feedback only after clicking", ({ onTestFinished }) => {
  const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  onTestFinished(() => network.mockRestore());
  const open = vi.fn();
  render(<AttachmentRows score={score} choirId="drive" rows={[audio, { ...audio, id: "link", kind: "link", name: "参考网页", url: "https://example.test" }]} available={false} canModify={false} canTrash={false} onSelect={open} />);
  expect(screen.queryByText("连接网络后可打开此附件。")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "示范.mp3" }));
  expect(screen.getByRole("status")).toHaveTextContent("连接网络后可打开此附件。");
  fireEvent.click(screen.getByRole("link", { name: "参考网页" }));
  expect(screen.getAllByRole("status")).toHaveLength(1);
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "关闭附件提示" }));
  expect(screen.queryByText("连接网络后可打开此附件。")).not.toBeInTheDocument();
  network.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "示范.mp3" }));
  expect(screen.getByRole("status")).toHaveTextContent("暂时无法读取附件。");
});
