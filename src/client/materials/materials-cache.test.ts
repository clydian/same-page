import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MaterialDirectory, MaterialEntry } from "../../shared/drive-materials";
import { localDatabase } from "../platform/local-database";
import {
  materialDirectoryKey, materialFileKey, materialFileRecords, readMaterialCatalog, writeMaterialCatalog,
} from "../platform/material-files";
import { activateAuthenticatedLocalOwner } from "../platform/local-workspace";
import { storeOfflineSession } from "../auth/offline-session";
import { captureFolderExportAccess, captureMaterialPdf, readMaterialDirectory, readMaterialPreview } from "./materials-cache";

beforeEach(async () => { await localDatabase.open(); });
afterEach(() => vi.unstubAllGlobals());

function material(name: string, kind: "file" | "folder", parentId: string | null = null): MaterialEntry {
  return {
    id: crypto.randomUUID(), name, kind, parentId, updatedAt: 1, sizeBytes: kind === "file" ? 1 : 0,
    scoreId: null, text: null, url: null,
  };
}

it("refreshes a directory and removes all obsolete copies within its drive", async () => {
  const user = "singer", drive = "drive";
  const owner = await activateAuthenticatedLocalOwner(user);
  const first = material("First", "folder"), second = material("Second", "folder");
  const nested = material("Nested", "folder", first.id);
  const firstFile = material("First file", "file", first.id);
  const nestedFile = material("Nested file", "file", nested.id);
  const secondFile = material("Second file", "file", second.id);
  const edited = material("Edited", "file"), retained = material("Retained", "file");
  const fresh = { ancestors: [], items: [{ ...edited, updatedAt: 2 }, retained] };

  const saveDirectory = (folderId: string | null, directory: MaterialDirectory) =>
    localDatabase.system.put({ key: materialDirectoryKey(owner, drive, folderId), value: JSON.stringify(directory) });
  await saveDirectory(null, { ancestors: [], items: [first, second, edited, retained] });
  await saveDirectory(first.id, { ancestors: [first], items: [nested, firstFile] });
  await saveDirectory(nested.id, { ancestors: [first, nested], items: [nestedFile] });
  await saveDirectory(second.id, { ancestors: [second], items: [secondFile] });

  const removed = [firstFile, nestedFile, secondFile, edited];
  const files = [
    ...[...removed, retained].map(entry => ({ entry, choirId: drive })),
    { entry: firstFile, choirId: "other-drive" },
  ].map(file => ({ ...file, key: materialFileKey(owner, file.choirId, file.entry.id), savedAt: 1 }));
  await writeMaterialCatalog(owner, files);
  await materialFileRecords().bulkPut(files.map(({ key }) => ({ key, value: "[1,1]", materialBytes: new ArrayBuffer(1) })));

  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(fresh)));
  await expect(readMaterialDirectory(user, drive, undefined, true, new AbortController().signal)).resolves.toEqual(fresh);
  const parent = await localDatabase.system.get(materialDirectoryKey(owner, drive));
  expect(JSON.parse(parent!.value)).toEqual(fresh);
  for (const folder of [first, nested, second]) {
    expect(await localDatabase.system.get(materialDirectoryKey(owner, drive, folder.id))).toBeUndefined();
  }
  for (const entry of removed) {
    expect(await materialFileRecords().get(materialFileKey(owner, drive, entry.id))).toBeUndefined();
  }
  const kept = files.slice(-2);
  expect(await readMaterialCatalog(owner)).toEqual(kept);
  for (const { key } of kept) {
    expect((await materialFileRecords().get(key))?.materialBytes.byteLength).toBe(1);
  }
});

async function cachedPdf() {
  const owner = await activateAuthenticatedLocalOwner("reader");
  const drive = "drive", file = material("Cover.pdf", "file"), signal = new AbortController().signal;
  const session = { userId: "reader", sessionId: "current", expiresAt: Date.now() + 60000 };
  await storeOfflineSession(session);
  const directory = { key: JSON.stringify([owner, drive]), ownerKey: owner, choirId: drive, membership: true,
    choir: { id: drive, name: "Test", guestAdmissionMode: "invite" as const }, scores: [] };
  await localDatabase.driveDirectories.put(directory);
  const key = materialDirectoryKey(owner, drive);
  await localDatabase.system.put({ key, value: JSON.stringify({ ancestors: [], items: [file] }) });
  await materialFileRecords().put({ key: materialFileKey(owner, drive, file.id), materialBytes: new Uint8Array([42]).buffer, value: "[1,1]" });
  return { directory, drive, file, session, signal };
}

it("verifies online access without downloading the cached body and clears it on denial", async () => {
  const { drive, file, signal } = await cachedPdf();
  const preview = (online = true) => readMaterialPreview("reader", drive, file, "/file", online, signal);
  const send = vi.fn().mockResolvedValueOnce(new Response(null, {
    headers: { "X-Same-Page-Material-Revision": "1", "Content-Length": "1" },
  })).mockRejectedValueOnce(new DOMException("slow", "TimeoutError"))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", send);
  expect((await preview())?.size).toBe(1);
  expect(send).toHaveBeenCalledExactlyOnceWith("/file", expect.objectContaining({ method: "HEAD", headers: { "X-Same-Page-Owner-User-Id": "reader" } }));
  await expect(preview()).rejects.toMatchObject({ name: "TimeoutError" });
  expect((await preview(false))?.size).toBe(1);
  await expect(preview()).rejects.toMatchObject({ status: 403 });
  expect(await preview(false)).toBeNull();
});

it("does not fall back to an old PDF if a different revision is online but the download fails", async () => {
  const { drive, file, signal } = await cachedPdf();
  const send = vi.fn().mockResolvedValueOnce(new Response(null, {
    headers: { "X-Same-Page-Material-Revision": "2", "Content-Length": "1" },
  })).mockRejectedValueOnce(new TypeError("connection lost"));
  vi.stubGlobal("fetch", send);
  expect(await readMaterialPreview("reader", drive, file, "/file", true, signal)).toBeNull();
  expect(send).toHaveBeenCalledTimes(2);
});

it("keeps a captured PDF across ordinary refreshes but stops on session replacement or drive revocation", async () => {
  const { directory, drive, file, session, signal } = await cachedPdf();
  const check = await captureFolderExportAccess("reader", drive, signal);
  const read = await captureMaterialPdf("reader", drive, file, true, signal);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ancestors: [], items: [] })));
  await readMaterialDirectory("reader", drive, undefined, true, signal);
  await check();
  expect(await read()).toEqual(new Uint8Array([42]).buffer);
  expect(fetch).toHaveBeenCalledOnce();
  await storeOfflineSession({ ...session, sessionId: "replacement" });
  await expect(check()).rejects.toThrow("material_access_changed");
  const next = await captureFolderExportAccess("reader", drive, signal);
  await localDatabase.driveDirectories.put({ ...directory, accessRevoked: true });
  await expect(next()).rejects.toThrow("material_access_changed");
  await expect(captureFolderExportAccess("reader", drive, signal)).rejects.toThrow("material_access_unavailable");
});

it("never substitutes a same-sized material from a different revision", async () => {
  const file = material("Cover.pdf", "file");
  await activateAuthenticatedLocalOwner("reader");
  const read = await captureMaterialPdf("reader", "drive", file, true, new AbortController().signal);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("B", { headers: { "X-Same-Page-Material-Revision": "2" } })));
  await expect(read()).rejects.toThrow("material_revision_unavailable");
});
