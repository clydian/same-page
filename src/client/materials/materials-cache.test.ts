import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MaterialDirectory, MaterialEntry } from "../../shared/drive-materials";
import { localDatabase } from "../platform/local-database";
import {
  materialDirectoryKey, materialFileKey, materialFileRecords, readMaterialCatalog, writeMaterialCatalog,
} from "../platform/material-files";
import { activateAuthenticatedLocalOwner } from "../platform/local-workspace";
import { storeOfflineSession } from "../auth/offline-session";
import { applyMaterialReceipt, captureFolderExportAccess, captureMaterialPdf, captureMaterialReceipt, captureOrderReceipt, readMaterialDirectory, readMaterialPreview } from "./materials-cache";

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

it("patches only matching complete directories and fences delayed receipts after denial", async () => {
  const { directory, file, drive, signal } = await cachedPdf();
  const update = await captureMaterialReceipt("reader", drive, signal);
  const renamed = { ...file, name: "Final.pdf", updatedAt: 2 };
  await update(renamed, false);
  await update(file, false);
  const offline = () => readMaterialDirectory("reader", drive, undefined, false, signal);
  expect((await offline())?.items).toEqual([renamed]);
  expect(await readMaterialPreview("reader", drive, file, "/file", false, signal)).toBeNull();
  const folder = material("New", "folder");
  await update(folder, true);
  await update(folder, true);
  const saved = (await offline())!;
  expect(saved.items).toEqual([renamed, folder]);
  const key = materialDirectoryKey(directory.ownerKey, drive, folder.id);
  await localDatabase.system.put({ key, value: JSON.stringify({ ancestors: [folder], items: [] }) });
  await update({ ...folder, name: "Renamed", updatedAt: 2 }, false);
  const child = await readMaterialDirectory("reader", drive, folder.id, false, signal);
  expect(child?.ancestors).toEqual([{ id: folder.id, name: "Renamed" }]);
  expect(applyMaterialReceipt(saved, material("Other", "folder", folder.id), true)).toBe(saved);
  expect(applyMaterialReceipt(saved, material("Deleted", "folder"), false)).toBe(saved);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "forbidden" }, { status: 403 })));
  await expect(readMaterialDirectory("reader", drive, undefined, true, signal)).rejects.toMatchObject({ status: 403 });
  await update(folder, true);
  expect(await offline()).toBeUndefined();
});

it.each(["current", "other", "conflict", "denied", "revoked", "gateway"])("limits a cold directory preview to the current session (%s)", async mode => {
  const { directory, drive, signal } = await cachedPdf();
  if (mode === "revoked") await localDatabase.driveDirectories.put({ ...directory, accessRevoked: true });
  const folder = material("Folder", "folder");
  const folderId = mode === "gateway" ? undefined : folder.id;
  const child = { ...material("Cached", "file", folderId), kind: "text" as const, text: "Private body" };
  const saved = { ancestors: folderId ? [{ id: folder.id, name: folder.name }] : [], items: [child] };
  await localDatabase.system.put({ key: materialDirectoryKey(directory.ownerKey, drive, folderId), value: JSON.stringify(saved) });
  let release!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { release = resolve; })));
  const show = vi.fn(), onFresh = vi.fn();
  const read = readMaterialDirectory("reader", drive, folderId, true, signal, {
    preview: { sessionId: mode === "other" ? "other" : "current", show }, requireFresh: mode === "conflict", onFresh,
  });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  if (mode === "current" || mode === "denied" || mode === "gateway") {
    await vi.waitFor(() => expect(show).toHaveBeenCalledWith(saved));
  }
  if (mode === "gateway") {
    release(new Response("gateway", { status: 403 }));
    await expect(read).rejects.toThrow("drive_read_unavailable");
    expect(show).toHaveBeenCalledOnce();
    expect(await readMaterialDirectory("reader", drive, folderId, false, signal)).toEqual(saved);
    return;
  }
  if (mode === "denied") {
    release(Response.json({ error: "forbidden" }, { status: 403 }));
    await expect(read).rejects.toMatchObject({ status: 403 });
    expect(show).toHaveBeenLastCalledWith();
    expect(onFresh).not.toHaveBeenCalled();
    return;
  }
  expect(onFresh).not.toHaveBeenCalled();
  const fresh = { ...saved, items: [] };
  release(Response.json(fresh));
  expect(await read).toEqual(fresh);
  expect(onFresh).toHaveBeenCalledWith(fresh);
  if (mode !== "current") expect(show).not.toHaveBeenCalled();
});

it("verifies online access without downloading the cached body and only clears it on confirmed denial", async () => {
  const { directory, drive, file, signal } = await cachedPdf();
  const preview = (online = true) => readMaterialPreview("reader", drive, file, "/file", online, signal);
  const send = vi.fn().mockResolvedValueOnce(new Response(null, {
    headers: { "X-Same-Page-Material-Revision": "1", "Content-Length": "1" },
  })).mockRejectedValueOnce(new DOMException("slow", "TimeoutError"))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ error: "forbidden" }, { status: 403 }));
  vi.stubGlobal("fetch", send);
  expect((await preview())?.size).toBe(1);
  expect(send).toHaveBeenCalledExactlyOnceWith("/file", expect.objectContaining({ method: "HEAD", headers: { "X-Same-Page-Owner-User-Id": "reader" } }));
  expect((await preview())?.size).toBe(1);
  expect((await preview(false))?.size).toBe(1);
  for (const status of [403, 404]) {
    await expect(preview()).rejects.toMatchObject({ status, confirmedDenial: false });
    expect((await preview(false))?.size).toBe(1);
  }
  await materialFileRecords().delete(materialFileKey(directory.ownerKey, drive, file.id));
  await expect(preview()).rejects.toMatchObject({ status: 403, confirmedDenial: true });
  expect(await readMaterialDirectory("reader", drive, undefined, false, signal)).toBeUndefined();
  expect(await preview(false)).toBeNull();
});

it("shows the saved PDF while HEAD is pending and stops on a changed revision", async () => {
  const { drive, file, signal } = await cachedPdf();
  const show = vi.fn(async () => {});
  let release!: (response: Response) => void;
  const send = vi.fn(() => new Promise<Response>(resolve => { release = resolve; }));
  vi.stubGlobal("fetch", send);
  const read = readMaterialPreview("reader", drive, file, "/file", true, signal, { sessionId: "current", show });
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(show).toHaveBeenCalledWith(expect.objectContaining({ size: 1 }));
  release(new Response(null, { headers: { "X-Same-Page-Material-Revision": "2", "Content-Length": "1" } }));
  await expect(read).rejects.toThrow("material_revision_unavailable");
  expect(send).toHaveBeenCalledOnce();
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

it("applies order receipts only to matching cached IDs and preserves refreshed metadata", async () => {
  const owner = await activateAuthenticatedLocalOwner("editor");
  const folder = material("Set", "folder");
  const a = material("A", "file", folder.id), b = material("B", "file", folder.id);
  const key = materialDirectoryKey(owner, "drive", folder.id);
  const save = await captureOrderReceipt("editor", "drive", folder.id, new AbortController().signal);
  const cached = async () => JSON.parse((await localDatabase.system.get(key))!.value).items;
  const renamed = { ...a, name: "New", updatedAt: 2 };
  await localDatabase.system.put({ key, value: JSON.stringify({ ancestors: [folder], items: [renamed, b] }) });
  await save([a.id, b.id], [b.id, a.id]);
  expect(await cached()).toEqual([b, renamed]);
  const changed = [b, material("C", "file", folder.id), renamed];
  await localDatabase.system.put({ key, value: JSON.stringify({ ancestors: [folder], items: changed }) });
  await save([b.id, a.id], [a.id, b.id]);
  expect(await cached()).toEqual(changed);
});

it("walks a deep-linked setlist offline without persisting partial parent listings", async () => {
  const { directory, drive, signal } = await cachedPdf();
  const key = (id?: string) => materialDirectoryKey(directory.ownerKey, drive, id);
  await localDatabase.system.delete(key());
  const folder = { id: crypto.randomUUID(), name: "Concert" };
  const setlist = { id: crypto.randomUUID(), name: "Set", isSetlist: true };
  const score = { ...material("A", "file", setlist.id), kind: "score", scoreId: "a" };
  const saved = { ancestors: [folder, setlist], items: [score, { ...score, id: crypto.randomUUID() }] };
  await localDatabase.system.put({ key: key(setlist.id), value: JSON.stringify(saved) });
  const read = (id?: string) => readMaterialDirectory("reader", drive, id, false, signal);
  expect(await read()).toMatchObject({ pathsOnly: true, ancestors: [], items: [folder] });
  expect(await read(folder.id)).toMatchObject({ pathsOnly: true, ancestors: [folder], items: [setlist] });
  expect(await read(setlist.id)).toEqual(saved);
  expect(await localDatabase.system.bulkGet([key(), key(folder.id)])).toEqual([undefined, undefined]);
  await localDatabase.driveDirectories.put({ ...directory, accessRevoked: true });
  expect(await read()).toBeNull();
});

it("uses only newly confirmed paths alongside stale listings until each parent refreshes", async () => {
  const { directory, drive, signal, file } = await cachedPdf();
  const key = (id?: string) => materialDirectoryKey(directory.ownerKey, drive, id);
  const folder = { id: crypto.randomUUID(), name: "Concert" };
  const setlist = { id: crypto.randomUUID(), name: "Set", isSetlist: true };
  const earlier = { ...setlist, id: crypto.randomUUID(), name: "Old" };
  const listing = { ancestors: [folder], items: [] };
  const fresh = { ancestors: [folder, setlist], items: [] };
  await localDatabase.system.put({ key: key(folder.id), value: JSON.stringify(listing) });
  await localDatabase.system.put({ key: key(earlier.id), value: JSON.stringify({ ancestors: [folder, earlier], items: [] }) });
  const read = (id?: string, online = false) => readMaterialDirectory("reader", drive, id, online, signal, { requireFresh: online });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(fresh)).mockResolvedValueOnce(Response.json(listing)));
  await read(setlist.id, true);
  expect(await read()).toMatchObject({ pathsOnly: true, items: [file, folder] });
  expect(await read(folder.id)).toMatchObject({ pathsOnly: true, items: [setlist] });
  expect(JSON.parse((await localDatabase.system.get(key()))!.value).items).toEqual([file]);
  expect(fetch).toHaveBeenCalledOnce();
  await read(folder.id, true);
  expect(await read(folder.id)).toEqual(listing);
});
