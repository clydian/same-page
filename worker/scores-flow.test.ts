import { effectiveCapabilities, emptyPermissions, noCapabilities } from "../src/shared/drive-permissions";
import { PDF_UPLOAD_RECOVERY_MS } from "../src/shared/pdf-uploads";
import { scoreVersionHistorySchema } from "../src/shared/scores";
import { setupNetwork } from "@msw/cloudflare";
import { env } from "cloudflare:workers";
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import worker from "./index";
import { provisionChoir } from "./choirs/provision";
import { drainObjectDeletionQueue } from "./storage/object-deletion-queue";
import { cleanupPendingMaterials } from "./materials/routes";
import { cleanupScoreStorage } from "./scores/cleanup";
import { cookieFrom, registerWithPassword, seedSession } from "./test/auth";

const network = setupNetwork();
let deliveredOtp = "";

beforeAll(() => network.enable());
afterAll(() => network.disable());

beforeEach(async () => {
  deliveredOtp = "";
  network.use(
    http.post("https://api.resend.com/emails", async ({ request }) => {
      const body = (await request.json()) as { text: string };
      deliveredOtp = body.text.match(/验证码：([0-9]{6})/)?.[1] ?? "";
      return HttpResponse.json({ id: crypto.randomUUID() });
    }),
  );
  await env.DB.batch(
    [
      "DELETE FROM annotation_sync_operations",
      "DELETE FROM annotation_objects",
      "DELETE FROM user_score_layer_preferences",
      "DELETE FROM user_drive_layer_preferences",
      "DELETE FROM annotation_layers",
      "DELETE FROM score_versions",
      "DELETE FROM scores",
      "DELETE FROM choirs",
      "DELETE FROM rate_limits",
      "DELETE FROM session",
      "DELETE FROM account",
      "DELETE FROM verification",
      "DELETE FROM user",
      // Deleting scores/versions queues object cleanup; clear after those triggers.
      "DELETE FROM score_object_deletions",
    ].map((query) => env.DB.prepare(query)),
  );
  await clearBucket();
});

afterEach(() => network.resetHandlers());

describe("PDF file library and delivery", () => {
  it("releases failed PDF reservations so both uploads can retry with the same receipt", async () => {
    const { adminCookie, choirId } = await createAdminChoir();
    const scores = `/api/choirs/${choirId}/scores`;
    const pdf = createMinimalPdf(400, 600);
    async function failThenRetry(path: string, existingBytes: number) {
      const id = crypto.randomUUID();
      const send = (bindings = env) => callWorker(path, uploadRequest(pdf, adminCookie, "重试.pdf", 1, id), bindings);
      // A timed-out request may outlive this test. Never patch the shared bucket.
      const put = vi.fn().mockRejectedValue(new Error("transfer interrupted"));
      const failingBucket = new Proxy(env.SCORES_BUCKET, { get(target, key) {
        if (key === "put") return put;
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      } });
      expect((await send({ ...env, SCORES_BUCKET: failingBucket })).status).toBe(500);
      expect(put).toHaveBeenCalledOnce();
      expect((await callWorker(`${path}/uploads/${id}`, { headers: { cookie: adminCookie } })).status).toBe(404);
      expect(await env.DB.prepare("SELECT storage_used_bytes FROM choirs WHERE id = ?").bind(choirId)
        .first("storage_used_bytes")).toBe(existingBytes);
      const retry = await send();
      expect(retry.status).toBe(201);
      return retry;
    }
    const created = await failThenRetry(scores, 0);
    const { score } = await created.json() as { score: { id: string; currentVersion: { id: string } } };
    const versions = `${scores}/${score.id}/versions`;
    const staged = await failThenRetry(versions, pdf.byteLength);
    expect(await staged.json()).toMatchObject({ version: { versionNumber: 3 } });
    expect(await (await callWorker(versions, { headers: { cookie: adminCookie } })).json())
      .toMatchObject({ currentVersionId: score.currentVersion.id, revision: 1 });
  });

  it("recovers a lost PDF receipt, deduplicates attempts, and preserves replacement revision checks", { timeout: 15_000 }, async () => {
    const { adminCookie, choirId } = await createAdminChoir();
    const headers = { cookie: adminCookie };
    const scoresPath = `/api/choirs/${choirId}/scores`;
    const uploadId = crypto.randomUUID();
    const pdf = createMinimalPdf(400, 600);
    const create = () => callWorker(scoresPath, uploadRequest(pdf, adminCookie, "弱网上传.pdf", 1, uploadId));
    const receiptPath = `${scoresPath}/uploads/${uploadId}`;
    expect((await callWorker(receiptPath, { headers })).status).toBe(404);
    const attempts = await Promise.all([create(), create()]);
    expect(attempts.map(response => response.status)).toContain(201);
    expect(attempts.every(response => [200, 201, 202].includes(response.status))).toBe(true);
    const receipt = await callWorker(receiptPath, { headers });
    expect(receipt.status).toBe(200);
    const recovered = await receipt.json() as { score: { id: string } };
    expect(await attempts.find(response => response.status === 201)!.json()).toEqual(recovered);
    expect(await (await create()).json()).toEqual(recovered);
    expect((await callWorker(scoresPath, uploadRequest(pdf, adminCookie, "不同动作.pdf", 1, uploadId))).status).toBe(409);
    const storage = () => env.DB.prepare("SELECT storage_used_bytes AS bytes FROM choirs WHERE id = ?").bind(choirId).first();
    expect(await storage()).toEqual({ bytes: pdf.byteLength });

    const replacementId = crypto.randomUUID();
    const versions = `${scoresPath}/${recovered.score.id}/versions`;
    const replacementReceipt = `${versions}/uploads/${replacementId}`;
    const replacement = createMinimalPdf(500, 700);
    const stage = () => callWorker(versions, uploadRequest(replacement, adminCookie, "替换.pdf", 1, replacementId));
    const staged = await stage();
    expect(staged.status).toBe(201);
    const candidateReceipt = await callWorker(replacementReceipt, { headers });
    expect(candidateReceipt.status).toBe(200);
    const candidate = await candidateReceipt.json() as { version: { id: string } };
    const { version } = candidate;
    expect(await staged.json()).toEqual(candidate);
    expect(await (await stage()).json()).toEqual(candidate);
    const publish = ({ id = replacementId, keepGeneratedXml = true } = {}) => callWorker(`${versions}/${version.id}/publish`, {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: 1, uploadId: id, keepGeneratedXml }),
    });
    expect((await publish({ id: uploadId })).status).toBe(409);
    const shiftReceiptTime = (offset: number) => env.DB.prepare("UPDATE pdf_upload_operations SET created_at = created_at + ? WHERE id = ?")
      .bind(offset, replacementId).run();
    await shiftReceiptTime(-PDF_UPLOAD_RECOVERY_MS);
    expect((await publish()).status).toBe(409);
    await shiftReceiptTime(PDF_UPLOAD_RECOVERY_MS);
    expect((await Promise.all([publish(), publish()])).map(response => response.status)).toEqual([204, 204]);
    expect((await publish({ keepGeneratedXml: false })).status).toBe(409);
    expect(await (await callWorker(replacementReceipt, { headers })).json()).toEqual({ version, published: true });
    expect((await callWorker(versions, uploadRequest(replacement, adminCookie, "旧窗口.pdf", 1, crypto.randomUUID()))).status).toBe(409);
    expect(await (await callWorker(versions, { headers })).json()).toMatchObject({ revision: 2, currentVersionId: version.id });
    expect(await storage()).toEqual({ bytes: pdf.byteLength + replacement.byteLength });
  });

  it("retires derived metadata without losing queued keys or PDF reference protection", async () => {
    const { adminCookie, choirId } = await createAdminChoir();
    const score = await upload(choirId, adminCookie, "保留.pdf", createMinimalPdf(200, 200));
    const version = await env.DB.prepare("SELECT object_key FROM score_versions WHERE id = ?")
      .bind(score.versionId).first<{ object_key: string }>();
    expect(version).not.toBeNull();
    const pdfKey = version!.object_key;
    const oldSchema = env.TEST_MIGRATIONS.find(migration => migration.name.startsWith("0015_"))!;
    const removal = env.TEST_MIGRATIONS.find(migration => migration.name.startsWith("0025_"))!;
    // Recreate the historical schema to exercise upgrading populated metadata.
    await env.DB.batch(oldSchema.queries.map((query: string) => env.DB.prepare(query)));
    await env.DB.prepare("INSERT INTO score_image_jobs VALUES (?, 'generation', 'ready', 0, NULL, NULL)")
      .bind(score.versionId).run();
    for (const key of ["derived-existing", "derived-new", pdfKey]) {
      await env.DB.prepare("INSERT INTO score_image_objects VALUES (?, ?, 'generation')").bind(key, score.versionId).run();
    }
    for (const key of ["derived-existing", "already-queued"]) {
      await env.SCORES_BUCKET.put(key, "old derivative");
      await env.DB.prepare("INSERT INTO score_object_deletions (id, object_key, created_at) VALUES (?, ?, 1)").bind(key, key).run();
    }
    await env.SCORES_BUCKET.put("derived-new", "new derivative");
    await env.DB.batch(removal.queries.map((query: string) => env.DB.prepare(query)));
    expect((await env.DB.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'score_image_%'").all()).results).toEqual([]);
    expect(await env.DB.prepare("SELECT id, created_at FROM score_object_deletions WHERE object_key = 'derived-existing'").first())
      .toEqual({ id: "derived-existing", created_at: 1 });
    expect((await env.DB.prepare("SELECT object_key FROM score_object_deletions ORDER BY object_key").all<{ object_key: string }>()).results.map(row => row.object_key))
      .toEqual(["derived-existing", "derived-new", "already-queued", pdfKey].sort());
    const deleteObject = env.SCORES_BUCKET.delete.bind(env.SCORES_BUCKET);
    const deletion = vi.spyOn(env.SCORES_BUCKET, "delete").mockImplementation(async key => {
      if (key === "derived-existing") throw new Error("storage unavailable");
      return deleteObject(key);
    });
    try {
      await expect(cleanupScoreStorage(env)).rejects.toThrow("storage unavailable");
      expect((await env.DB.prepare("SELECT id FROM score_object_deletions").all()).results).toEqual([{ id: "derived-existing" }]);
    } finally {
      deletion.mockRestore();
    }
    await cleanupScoreStorage(env);
    for (const key of ["derived-existing", "derived-new", "already-queued"]) expect(await env.SCORES_BUCKET.head(key)).toBeNull();
    expect(await env.SCORES_BUCKET.head(pdfKey)).not.toBeNull();
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM score_object_deletions").first()).toEqual({ count: 0 });
    expect((await callWorker(`/api/choirs/${choirId}/scores/${score.id}/pdf`, { headers: { cookie: adminCookie } })).status).toBe(200);
  });

  it("creates a material from a ready score and preserves replay and missing-score responses", async () => {
    const { adminCookie, choirId } = await createAdminChoir();
    const score = await upload(choirId, adminCookie, "排练.pdf", createMinimalPdf(200, 200));
    const owner = await env.DB.prepare("SELECT user_id FROM memberships WHERE choir_id = ?").bind(choirId).first<string>("user_id");
    const headers = { cookie: adminCookie, "x-same-page-owner-user-id": owner!, "content-type": "application/json" };
    const id = crypto.randomUUID();
    const add = (scoreId: string, entryId = id, skipExisting = false) => callWorker(`/api/choirs/${choirId}/materials?receipt=entry&skipExisting=${Number(skipExisting)}`, {
      method: "POST", headers, body: JSON.stringify({ id: entryId, parentId: null, kind: "score", scoreId }),
    });

    const created = await add(score.id);
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ id, entry: { id, scoreId: score.id, name: "排练.pdf" } });
    expect(await (await add(score.id)).json()).toEqual({ id });
    expect(await (await add(score.id, crypto.randomUUID(), true)).json()).toEqual({ id });
    expect((await add(crypto.randomUUID())).status).toBe(404);
    await callWorker(`/api/choirs/${choirId}/scores/${score.id}`, { method: "DELETE", headers: { cookie: adminCookie } });
    expect((await add(score.id, crypto.randomUUID())).status).toBe(409);
  });

  it("appends available scores in one ordered batch and replays without duplicating references", async () => {
    const { adminCookie, choirId } = await createAdminChoir();
    const a = await upload(choirId, adminCookie, "A.pdf", createMinimalPdf(200, 200));
    const b = await upload(choirId, adminCookie, "B.pdf", createMinimalPdf(200, 210));
    const owner = await env.DB.prepare("SELECT user_id FROM memberships WHERE choir_id = ?").bind(choirId).first<string>("user_id");
    const headers = { cookie: adminCookie, "x-same-page-owner-user-id": owner!, "content-type": "application/json" };
    const path = `/api/choirs/${choirId}/materials`;
    const add = (scoreIds: string[]) => callWorker(path + "/scores", {
      method: "POST", headers, body: JSON.stringify({ parentId: null,
        references: scoreIds.map(scoreId => ({ id: crypto.randomUUID(), scoreId })) }),
    });
    const first = await add([b.id, crypto.randomUUID(), a.id]);
    expect(first.status).toBe(200);
    const { entries } = await first.json() as { entries: { scoreId: string }[] };
    expect(entries.map(entry => entry.scoreId)).toEqual([b.id, a.id]);
    expect(await (await add([a.id, b.id])).json()).toEqual({ entries });
    expect(await (await callWorker(path, { headers })).json()).toEqual({ ancestors: [], items: entries });
  });

  it("lists material roots and nested folders and distinguishes invalid from missing folders", async () => {
    const { adminCookie, choirId } = await createAdminChoir();
    const owner = await env.DB.prepare("SELECT user_id FROM memberships WHERE choir_id = ?").bind(choirId).first<string>("user_id");
    const headers = { cookie: adminCookie, "x-same-page-owner-user-id": owner!, "content-type": "application/json" };
    const path = `/api/choirs/${choirId}/materials`;
    const list = (query = "") => callWorker(path + query, { headers });
    const folder = async (name: string, parentId: string | null) => {
      const id = crypto.randomUUID();
      expect((await callWorker(path, { method: "POST", headers,
        body: JSON.stringify({ id, parentId, kind: "folder", name }),
      })).status).toBe(201);
      return { id, name };
    };
    expect(await (await list()).json()).toEqual({ ancestors: [], items: [] });
    const parent = await folder("排练", null);
    const child = await folder("周五", parent.id);
    expect(await (await list()).json()).toMatchObject({ ancestors: [], items: [parent] });
    expect(await (await list(`?folder=${parent.id}`)).json()).toMatchObject({ ancestors: [parent], items: [child] });
    expect(await (await list(`?folder=${child.id}`)).json()).toEqual({ ancestors: [parent, child], items: [] });
    expect((await list("?folder=")).status).toBe(400);
    expect((await list(`?folder=${crypto.randomUUID()}`)).status).toBe(404);
  });

  it("rejects stale and unversioned material edits after a versioned save in the same millisecond", async () => {
    const { adminCookie, choirId } = await createAdminChoir();
    const owner = await env.DB.prepare("SELECT user_id FROM memberships WHERE choir_id = ?").bind(choirId).first<string>("user_id");
    const headers = { cookie: adminCookie, "x-same-page-owner-user-id": owner!, "content-type": "application/json" };
    const path = `/api/choirs/${choirId}/materials`;
    const id = crypto.randomUUID();
    const edit = (text: string, expectedUpdatedAt?: number | null, query = "") => callWorker(`${path}/${id}${query}`, {
      method: "PATCH", headers, body: JSON.stringify({ name: "排练", text, expectedUpdatedAt }),
    });
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const create = () => callWorker(path + "?receipt=entry", { method: "POST", headers,
        body: JSON.stringify({ id, parentId: null, kind: "text", name: "排练", text: "待定" }),
      });
      const created = await create();
      expect(created.status).toBe(201);
      expect(await created.json()).toMatchObject({ id, entry: { id, kind: "text", parentId: null, text: "待定", updatedAt: now } });
      expect(await (await create()).json()).toEqual({ id });
      expect((await edit("无效版本", null)).status).toBe(400);
      expect((await edit("14 点")).status).toBe(204);
      expect((await edit("过期", now)).status).toBe(409);
      const saved = await edit(" 16 点 ", now + 1, "?receipt=entry");
      expect(await saved.json()).toMatchObject({ entry: { id, text: "16 点", updatedAt: now + 2 } });
      expect((await edit("14 点带谱架", now + 1)).status).toBe(409);
      expect((await edit("旧客户端重试")).status).toBe(409);
      expect(await (await callWorker(path, { headers })).json()).toMatchObject({
        items: [{ id, text: "16 点", updatedAt: now + 2 }],
      });
    } finally { clock.mockRestore(); }
  });

  async function uploadMaterial() {
    const { adminCookie, choirId } = await createAdminChoir();
    const owner = await env.DB.prepare("SELECT user_id FROM memberships WHERE choir_id = ?")
      .bind(choirId).first<string>("user_id");
    if (!owner) throw new Error("Missing test drive owner");
    const id = crypto.randomUUID();
    const directory = `/api/choirs/${choirId}/materials`;
    const file = `${directory}/file/${id}`;
    const contents = new TextEncoder().encode("Synthetic rehearsal material");
    const headers = { cookie: adminCookie, "x-same-page-owner-user-id": owner };
    const uploaded = await callWorker(`${file}?name=rehearsal.txt&receipt=entry`, {
      method: "PUT",
      headers: { ...headers, "content-length": String(contents.byteLength), "content-type": "application/octet-stream" },
      body: contents,
    });
    expect(uploaded.status).toBe(201);
    expect(await uploaded.json()).toMatchObject({ id, entry: { id, kind: "file", name: "rehearsal.txt", sizeBytes: contents.byteLength } });
    const key = await env.DB.prepare("SELECT object_key FROM drive_materials WHERE choir_id = ? AND id = ?")
      .bind(choirId, id).first<string>("object_key");
    if (!key) throw new Error("Missing test material object key");
    return { directory, id, file, key, headers, contents };
  }

  it("checks a cached material against live object metadata without opening its body", async () => {
    const { file, key, headers, contents } = await uploadMaterial();
    const reads: string[] = [];
    const bucket = new Proxy(env.SCORES_BUCKET, { get(target, property) {
      if (property === "get" || property === "head") return (key: string) => {
        reads.push(property);
        return target[property](key);
      };
      return Reflect.get(target, property);
    } });
    const runtime = { ...env, SCORES_BUCKET: bucket };
    const probe = () => callWorker(file, { method: "HEAD", headers }, runtime);
    expect((await callWorker(file, { method: "HEAD", headers: {
      ...headers, "x-same-page-owner-user-id": crypto.randomUUID(),
    } }, runtime)).status).toBe(403);
    expect(reads).toEqual([]);

    const head = await probe();
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();
    expect(reads).toEqual(["head"]);
    const download = await callWorker(file, { headers }, runtime);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(contents);
    expect(reads).toEqual(["head", "get"]);
    for (const name of ["content-length", "content-type", "content-disposition", "cache-control", "x-content-type-options", "x-same-page-material-revision"]) {
      expect(head.headers.get(name)).toBeTruthy();
      expect(head.headers.get(name)).toBe(download.headers.get(name));
    }

    // A directory entry alone cannot certify a cached copy.
    await env.SCORES_BUCKET.put(key, "short");
    expect((await probe()).headers.get("content-length")).toBe("5");
    await env.SCORES_BUCKET.delete(key);
    expect((await probe()).status).toBe(404);
    expect(reads).toEqual(["head", "get", "head", "head"]);
  });

  it("preserves a referenced drive material while draining queued object cleanup", async () => {
    const { directory, id, file, key, headers, contents } = await uploadMaterial();
    await env.DB.prepare("INSERT INTO score_object_deletions (id, object_key) VALUES (?, ?)")
      .bind(crypto.randomUUID(), key).run();

    const runScheduledCleanup = async () => {
      const context = createExecutionContext();
      worker.scheduled(createScheduledController(), env, context);
      await waitOnExecutionContext(context);
    };
    await runScheduledCleanup();
    const retained = await callWorker(file, { headers });
    expect(retained.status).toBe(200);
    expect(new Uint8Array(await retained.arrayBuffer())).toEqual(contents);
    expect(await env.DB.prepare("SELECT id FROM score_object_deletions WHERE object_key = ?").bind(key).first()).toBeNull();

    expect((await callWorker(`${directory}/${id}`, { method: "DELETE", headers })).status).toBe(204);
    await runScheduledCleanup();
    expect(await env.SCORES_BUCKET.head(key)).toBeNull();
  });

  it("requeues a late material upload after its reservation and original cleanup request are gone", async () => {
    const { adminCookie, choirId } = await createAdminChoir();
    const owner = await env.DB.prepare("SELECT user_id FROM memberships WHERE choir_id = ?")
      .bind(choirId).first<string>("user_id");
    if (!owner) throw new Error("Missing test drive owner");
    await env.DB.prepare("UPDATE choirs SET plan = 'free' WHERE id = ?").bind(choirId).run();
    const id = crypto.randomUUID();
    const file = `/api/choirs/${choirId}/materials/file/${id}`;
    const contents = new TextEncoder().encode("Late rehearsal material");
    const put = env.SCORES_BUCKET.put.bind(env.SCORES_BUCKET);
    let key = "";
    const delayedPut = vi.spyOn(env.SCORES_BUCKET, "put").mockImplementationOnce(async (...args) => {
      key = args[0];
      await env.DB.prepare("UPDATE drive_materials SET updated_at = 0 WHERE choir_id = ? AND id = ?")
        .bind(choirId, id).run();
      await cleanupPendingMaterials(env.DB);
      await cleanupScoreStorage(env);
      return put(...args);
    });
    try {
      const response = await callWorker(`${file}?name=rehearsal.txt`, {
        method: "PUT",
        headers: { cookie: adminCookie, "x-same-page-owner-user-id": owner, "content-length": String(contents.byteLength) },
        body: contents,
      });
      expect(response.status).toBe(403);
      expect(await env.SCORES_BUCKET.head(key)).not.toBeNull();
      expect(await env.DB.prepare("SELECT platform_bytes FROM score_object_deletions WHERE object_key = ?")
        .bind(key).first()).toEqual({ platform_bytes: contents.byteLength });
    } finally {
      delayedPut.mockRestore();
    }
    await cleanupScoreStorage(env);
    expect(await env.SCORES_BUCKET.head(key)).toBeNull();
    expect(await env.DB.prepare("SELECT bytes FROM free_file_storage_usage").first()).toEqual({ bytes: 0 });
  });

  it("refuses to publish a material if the uploader's membership ends during transfer", async () => {
    const { adminCookie, choirId, joinCode } = await createAdminChoir();
    const email = "material-uploader@example.test";
    const { cookie } = await registerWithPassword({ callWorker, email, latestOtp: () => deliveredOtp });
    const joined = await callWorker("/api/choirs/join", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ admission: "invite", joinCode, displayName: "资料上传员" }),
    });
    expect(joined.status).toBe(201);
    const { membership } = await joined.json() as { membership: { id: string } };
    const userId = await env.DB.prepare("UPDATE memberships SET permissions = ? WHERE id = ? RETURNING user_id")
      .bind(JSON.stringify({ operations: ["uploadFiles"], sharedLayers: [] }), membership.id).first<string>("user_id");
    if (!userId) throw new Error("Missing test material uploader");

    const file = `/api/choirs/${choirId}/materials/file/${crypto.randomUUID()}`;
    const contents = new TextEncoder().encode("Rehearsal material");
    const put = env.SCORES_BUCKET.put.bind(env.SCORES_BUCKET);
    const removeDuringPut = vi.spyOn(env.SCORES_BUCKET, "put").mockImplementationOnce(async (...args) => {
      // Leave the stored upload grant in place to exercise the active-member filter.
      await env.DB.prepare("UPDATE memberships SET status = 'removed', removed_at = ? WHERE id = ?")
        .bind(Date.now(), membership.id).run();
      return put(...args);
    });
    try {
      const response = await callWorker(`${file}?name=rehearsal.txt`, {
        method: "PUT",
        headers: { cookie, "x-same-page-owner-user-id": userId, "content-length": String(contents.byteLength) },
        body: contents,
      });
      expect(removeDuringPut).toHaveBeenCalledOnce();
      expect(response.status).toBe(403);
      expect((await callWorker(file, { headers: { cookie: adminCookie } })).status).toBe(404);
    } finally {
      removeDuringPut.mockRestore();
    }
  });

  it("does not truncate literal long filename searches on either library endpoint", async () => {
    const { adminCookie, choirId } = await createAdminChoir();
    const name = "合唱排练".repeat(31) + "%_结尾.pdf";
    const score = await upload(choirId, adminCookie, name, createMinimalPdf(200, 200));
    for (const endpoint of ["scores", "bootstrap"]) {
      for (const [query, matches] of [[name, true], ["%_", true], ["\\", false], ["合唱排练".repeat(31) + "不匹配", false]] as const) {
        const response = await callWorker(`/api/choirs/${choirId}/${endpoint}?q=${encodeURIComponent(query)}`, { headers: { cookie: adminCookie } });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ scores: matches ? [{ id: score.id }] : [] });
      }
    }
  });

  it.each([-1, 0, 1])("restores only strictly before expiration (offset %i)", async (offset) => {
    const { adminCookie, choirId } = await createAdminChoir();
    const score = await upload(choirId, adminCookie, "期限.pdf", createMinimalPdf(200, 200));
    const now = Date.now();
    await env.DB.prepare("UPDATE scores SET trashed_at = ?, trash_expires_at = ? WHERE id = ?").bind(now - 30 * 86400000, now + offset, score.id).run();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const response = await callWorker(`/api/choirs/${choirId}/scores/${score.id}/restore`, { method: "POST", headers: { cookie: adminCookie } });
      expect(response.status).toBe(offset > 0 ? 204 : 404);
    } finally { clock.mockRestore(); }
  });

  it("excludes expired trash and refuses restoration before delayed cleanup", async () => {
    const { adminCookie, choirId } = await createAdminChoir();
    const pdf = createMinimalPdf(200, 200);
    const score = await upload(choirId, adminCookie, "过期.pdf", pdf);
    await callWorker(`/api/choirs/${choirId}/scores/${score.id}`, { method: "DELETE", headers: { cookie: adminCookie } });
    const readTrash = async () => (await callWorker(`/api/choirs/${choirId}/scores/trash`, { headers: { cookie: adminCookie } })).json();
    expect(await readTrash()).toMatchObject({
      scores: [{ id: score.id, trashedAt: expect.any(Number), trashExpiresAt: expect.any(Number) }],
    });
    await env.DB.prepare("UPDATE scores SET trashed_at = ?, trash_expires_at = ? WHERE id = ?").bind(Date.now() - 31 * 86400000, Date.now() - 86400000, score.id).run();
    expect(await readTrash()).toMatchObject({ scores: [], storage: { usedBytes: pdf.byteLength } });
    const restored = await callWorker(`/api/choirs/${choirId}/scores/${score.id}/restore`, { method: "POST", headers: { cookie: adminCookie } });
    expect(restored.status).toBe(404);
    await cleanupScoreStorage(env);
    expect((await callWorker(`/api/choirs/${choirId}/scores/${score.id}/restore`, { method: "POST", headers: { cookie: adminCookie } })).status).toBe(404);
  });

  it("bounds scheduled score and PDF version expiry and expires the remaining rows on the next run", async () => {
    const { adminCookie, choirId } = await createAdminChoir();
    const pdf = createMinimalPdf(200, 200);
    const current = await upload(choirId, adminCookie, "当前谱.pdf", pdf);
    const now = Date.now();
    const sequence = "WITH RECURSIVE batch(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM batch WHERE n<101)";
    await env.DB.batch([
      env.DB.prepare(`${sequence}
        INSERT INTO scores (id, choir_id, file_name, file_name_key, current_version_id, trashed_at, trash_expires_at)
        SELECT 'expired-score-' || n, ?1, 'expired.pdf', 'expired.pdf', 'trashed-pdf-' || n, ?2-102, ?2-n FROM batch`)
        .bind(choirId, now),
      env.DB.prepare(`INSERT INTO score_versions
        (id, choir_id, score_id, version_number, object_key, size_bytes, sha256, page_count, state)
        SELECT current_version_id, choir_id, id, 1, current_version_id, 1, ?1, 1, 'ready'
        FROM scores WHERE choir_id = ?2 AND trashed_at IS NOT NULL`).bind("a".repeat(64), choirId),
      env.DB.prepare(`${sequence}
        INSERT INTO score_versions
        (id, choir_id, score_id, version_number, object_key, size_bytes, sha256, page_count, state, candidate_expires_at)
        SELECT 'expired-candidate-' || n, ?, ?, n+1, 'expired-candidate-' || n, 1, ?, 1, 'ready', ? FROM batch`)
        .bind(choirId, current.id, "a".repeat(64), now),
      env.DB.prepare("UPDATE choirs SET storage_used_bytes = storage_used_bytes + 202 WHERE id = ?").bind(choirId),
    ]);

    for (const remaining of [1, 0]) {
      const context = createExecutionContext();
      worker.scheduled(createScheduledController(), env, context);
      await waitOnExecutionContext(context);
      const trash = await env.DB.prepare("SELECT id FROM scores WHERE choir_id = ? AND trashed_at IS NOT NULL")
        .bind(choirId).all();
      expect(trash.results).toEqual(remaining ? [{ id: "expired-score-1" }] : []);
      const candidates = await env.DB.prepare("SELECT count(*) AS count FROM score_versions WHERE score_id = ? AND id <> ?")
        .bind(current.id, current.versionId).first();
      expect(candidates).toEqual({ count: remaining });
      expect(await env.DB.prepare("SELECT storage_used_bytes AS bytes FROM choirs WHERE id = ?").bind(choirId).first())
        .toEqual({ bytes: pdf.byteLength + 2 * remaining });
    }

    const response = await callWorker(`/api/choirs/${choirId}/scores/${current.id}/pdf`, { headers: { cookie: adminCookie } });
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(pdf);
  });

  it("uses file names, exposes validated uploads immediately, and preserves replacement delivery", async () => {
    const { adminCookie, choirId, joinCode } = await createAdminChoir();

    const invalidResponse = await callWorker(
      `/api/choirs/${choirId}/scores`,
      uploadRequest(new TextEncoder().encode("not a pdf"), adminCookie, "损坏.pdf"),
    );
    expect(invalidResponse.status).toBe(422);
    expect(await invalidResponse.json()).toEqual({ error: "invalid_pdf" });

    const tenPdf = createMinimalPdf(612, 792);
    const tenUpload = await upload(choirId, adminCookie, "练习 10.pdf", tenPdf);
    const twoPdf = createMinimalPdf(400, 400);
    const twoUpload = await upload(choirId, adminCookie, "练习 2.pdf", twoPdf);
    const defaultLayers = await env.DB.prepare(
      `SELECT default_slot, kind, name
       FROM annotation_layers
       WHERE score_id = ? AND default_slot IS NOT NULL
       ORDER BY sort_order`,
    )
      .bind(tenUpload.id)
      .all<{ default_slot: string; kind: string; name: string }>();
    expect(defaultLayers.results).toEqual(
      [
        ["E", "Everyone"],
        ["S", "Soprano"],
        ["A", "Alto"],
        ["T", "Tenor"],
        ["B", "Bass"],
      ].map(([slot, name]) => ({ default_slot: slot, kind: "shared", name })),
    );

    const duplicate = await callWorker(
      `/api/choirs/${choirId}/scores`,
      uploadRequest(createMinimalPdf(300, 300), adminCookie, "练习 10.PDF"),
    );
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({ error: "filename_conflict" });

    const guestCookie = await createGuestCookie(joinCode!);
    const guestList = await callWorker(`/api/choirs/${choirId}/scores`, {
      headers: { cookie: guestCookie },
    });
    const guestPayload = (await guestList.json()) as {
      scores: Array<{ id: string; fileName: string }>;
      permissions: { capabilities: ReturnType<typeof noCapabilities> };
    };
    expect(guestPayload.permissions).toEqual({ capabilities: noCapabilities() });
    expect(guestList.headers.get("Server-Timing")).toMatch(
      /auth;dur=.*access;dur=.*d1;dur=.*total;dur=/,
    );
    expect(guestPayload.scores.map((score) => score.fileName)).toEqual([
      "练习 2.pdf",
      "练习 10.pdf",
    ]);

    const driveBootstrap = await callWorker(`/api/choirs/${choirId}/bootstrap`, {
      headers: { cookie: guestCookie },
    });
    expect(await driveBootstrap.json()).toMatchObject({
      choir: { id: choirId, name: "小红花云盘", guestAdmissionMode: "invite" },
      scores: [{ fileName: "练习 2.pdf" }, { fileName: "练习 10.pdf" }],
      permissions: { capabilities: noCapabilities(), access: "guest" },
    });
    expect(driveBootstrap.headers.get("Server-Timing")).toMatch(
      /auth;dur=.*access;dur=.*d1;dur=.*total;dur=/,
    );
    const filteredDriveBootstrap = await callWorker(
      `/api/choirs/${choirId}/bootstrap?q=${encodeURIComponent("10.PDF")}`,
      { headers: { cookie: guestCookie } },
    );
    expect(await filteredDriveBootstrap.json()).toMatchObject({
      choir: { id: choirId },
      scores: [{ id: tenUpload.id, fileName: "练习 10.pdf" }],
    });
    const emptyDriveBootstrap = await callWorker(
      `/api/choirs/${choirId}/bootstrap?q=${encodeURIComponent("没有结果")}`,
      { headers: { cookie: guestCookie } },
    );
    expect(emptyDriveBootstrap.status).toBe(200);
    expect(await emptyDriveBootstrap.json()).toMatchObject({
      choir: { id: choirId },
      scores: [],
    });

    const adminDriveBootstrap = await callWorker(
      `/api/choirs/${choirId}/bootstrap`,
      { headers: { cookie: adminCookie } },
    );
    expect(await adminDriveBootstrap.json()).toMatchObject({
      permissions: { capabilities: effectiveCapabilities(true, emptyPermissions(), emptyPermissions()), access: "membership" },
    });

    const bootstrap = await callWorker(
      `/api/choirs/${choirId}/scores/${tenUpload.id}/sync`,
      { headers: { cookie: guestCookie } },
    );
    expect(await bootstrap.json()).toMatchObject({
      state: "active",
      score: { id: tenUpload.id, fileName: "练习 10.pdf" },
      permissions: { capabilities: noCapabilities() },
    });
    const adminBootstrap = await callWorker(
      `/api/choirs/${choirId}/scores/${tenUpload.id}/sync`,
      { headers: { cookie: adminCookie } },
    );
    expect(await adminBootstrap.json()).toMatchObject({
      state: "active",
      permissions: { capabilities: effectiveCapabilities(true, emptyPermissions(), emptyPermissions()) },
    });
    const missingBootstrap = await callWorker(
      `/api/choirs/${choirId}/scores/missing/sync`,
      { headers: { cookie: guestCookie } },
    );
    expect(missingBootstrap.status).toBe(404);

    const search = await callWorker(
      `/api/choirs/${choirId}/scores?q=${encodeURIComponent("10.PDF")}`,
      { headers: { cookie: guestCookie } },
    );
    expect(await search.json()).toMatchObject({
      storage: { usedBytes: tenPdf.byteLength + twoPdf.byteLength },
      scores: [{ id: tenUpload.id, fileName: "练习 10.pdf" }],
    });

    const pdfPath = `/api/choirs/${choirId}/scores/${tenUpload.id}/pdf`;
    const rangeResponse = await callWorker(pdfPath, {
      headers: { cookie: guestCookie, Range: "bytes=0-7" },
    });
    expect(rangeResponse.status).toBe(206);
    expect(rangeResponse.headers.get("Server-Timing")).toMatch(
      /auth;dur=.*access;dur=.*d1;dur=.*r2;dur=.*total;dur=/,
    );
    expect(rangeResponse.headers.get("Content-Range")).toBe(
      `bytes 0-7/${tenPdf.byteLength}`,
    );
    expect(new TextDecoder().decode(await rangeResponse.arrayBuffer())).toBe("%PDF-1.4");

    const cached = await callWorker(pdfPath, {
      headers: { cookie: guestCookie, Range: "bytes=0-7", "If-None-Match": `W/${rangeResponse.headers.get("ETag")}` },
    });
    expect(cached.status).toBe(304);
    expect(cached.headers.get("Server-Timing")).not.toContain("r2;");

    const rename = await renameScore(choirId, tenUpload.id, adminCookie, "排练曲.pdf");
    expect(rename.status).toBe(200);
    const renameConflict = await renameScore(
      choirId,
      tenUpload.id,
      adminCookie,
      "练习 2.PDF",
    );
    expect(renameConflict.status).toBe(409);

    const replacementPdf = createMinimalPdf(595, 842);
    const replacement = await callWorker(
      `/api/choirs/${choirId}/scores/${tenUpload.id}/versions`,
      uploadRequest(replacementPdf, adminCookie, "replacement.pdf"),
    );
    expect(replacement.status).toBe(201);
    const replacementPayload = (await replacement.json()) as {
      version: { id: string; versionNumber: number };
    };
    expect(replacementPayload.version.versionNumber).toBe(2);
    expect((await publishVersion(choirId, tenUpload.id, replacementPayload.version.id, adminCookie, 1)).status).toBe(204);
    const oldVersion = await callWorker(
      `/api/choirs/${choirId}/scores/${tenUpload.id}/versions/${tenUpload.versionId}/pdf`,
      { headers: { cookie: guestCookie } },
    );
    expect(oldVersion.status).toBe(200);
    expect((await oldVersion.arrayBuffer()).byteLength).toBe(tenPdf.byteLength);

    const usedBytes = await env.DB.prepare("SELECT storage_used_bytes FROM choirs WHERE id = ?")
      .bind(choirId).first<number>("storage_used_bytes");
    expect(usedBytes).toBeGreaterThan(replacementPdf.byteLength);
    await env.DB.prepare(
      "UPDATE choirs SET storage_limit_bytes = storage_used_bytes WHERE id = ?",
    )
      .bind(choirId)
      .run();
    const quota = await callWorker(
      `/api/choirs/${choirId}/scores/${tenUpload.id}/versions`,
      uploadRequest(createMinimalPdf(250, 250), adminCookie, "replacement.pdf", 2),
    );
    expect(quota.status).toBe(409);
    expect(await quota.json()).toEqual({ error: "storage_quota_exceeded" });

    expect(twoUpload.id).not.toBe(tenUpload.id);
  });

  it("puts replaced PDFs in trash and restores an independent score without changing current notes or quota", async () => {
    const { adminCookie, choirId, joinCode } = await createAdminChoir();
    const guestCookie = await createGuestCookie(joinCode!);
    const original = await upload(choirId, adminCookie, "原谱.pdf", createMinimalPdf(400, 400));
    const path = `/api/choirs/${choirId}/scores/${original.id}`;
    const headers = { cookie: adminCookie };
    const beforeLayers = (await env.DB.prepare("SELECT id FROM annotation_layers WHERE score_id = ? ORDER BY id").bind(original.id).all()).results;
    const staged = await callWorker(`${path}/versions`, uploadRequest(createMinimalPdf(500, 600), adminCookie, "新谱.pdf", 1));
    const next = (await staged.json() as { version: { id: string } }).version;
    expect((await publishVersion(choirId, original.id, next.id, adminCookie, 1)).status).toBe(204);
    const trashPath = `/api/choirs/${choirId}/pdf-trash`;
    expect((await callWorker(trashPath, { headers: { cookie: guestCookie } })).status).toBe(403);
    expect(await (await callWorker(trashPath, { headers })).json()).toMatchObject({ files: [{ id: original.versionId, scoreId: original.id, fileName: "原谱.pdf" }] });
    const used = await env.DB.prepare("SELECT storage_used_bytes FROM choirs WHERE id = ?").bind(choirId).first();
    const stamp = (await env.DB.prepare("SELECT replaced_at FROM score_versions WHERE id = ?").bind(original.versionId).first<{ replaced_at: number }>())!.replaced_at;
    const restore = (fileName: string) => callWorker(`${trashPath}/${original.versionId}/restore`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ fileName, expectedReplacedAt: stamp }) });
    expect((await restore("原谱.pdf")).status).toBe(409);
    expect((await callWorker(`${path}/pdf`, { headers })).headers.get("X-Score-Version")).toBe(next.id);
    const race = await Promise.all([restore("原谱（恢复）.pdf"), restore("原谱（恢复）.pdf")]);
    expect(race.map(response => response.status)).toEqual([200, 200]);
    const target = (await race[0].json() as { scoreId: string }).scoreId;
    expect((await restore("原谱（恢复）.pdf")).status).toBe(200);
    expect(await (await callWorker(trashPath, { headers })).json()).toEqual({ files: [] });
    expect((await callWorker(`${path}/pdf`, { headers })).headers.get("X-Score-Version")).toBe(next.id);
    expect((await callWorker(`/api/choirs/${choirId}/scores/${target}/pdf`, { headers })).headers.get("X-Score-Version")).toBe(original.versionId);
    expect((await env.DB.prepare("SELECT id FROM annotation_layers WHERE score_id = ? ORDER BY id").bind(original.id).all()).results).toEqual(beforeLayers);
    expect((await env.DB.prepare("SELECT id FROM annotation_layers WHERE score_id = ?").bind(target).all()).results.length).toBe(beforeLayers.length);
    const restoredLayers = await callWorker(`/api/choirs/${choirId}/scores/${target}/layers`, { headers });
    expect(restoredLayers.status).toBe(200);
    const layers = (await restoredLayers.json() as { layers: { id: string }[] }).layers;
    for (const layer of layers) expect(layer.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await env.DB.prepare("SELECT storage_used_bytes FROM choirs WHERE id = ?").bind(choirId).first()).toEqual(used);
    await cleanupScoreStorage(env);
    expect((await callWorker(`/api/choirs/${choirId}/scores/${target}/pdf`, { headers })).status).toBe(200);
    // Restored old bytes cannot subsequently be published over the source score.
    expect((await publishVersion(choirId, original.id, original.versionId, adminCookie, 2)).status).toBe(409);
    const targetPath = `/api/choirs/${choirId}/scores/${target}`;
    const again = await callWorker(`${targetPath}/versions`, uploadRequest(createMinimalPdf(600, 700), adminCookie, "再次替换.pdf", 1));
    expect(again.status).toBe(201);
    const againVersion = (await again.json() as { version: { id: string } }).version;
    expect((await publishVersion(choirId, target, againVersion.id, adminCookie, 1)).status).toBe(204);
    const secondStamp = (await env.DB.prepare("SELECT replaced_at FROM score_versions WHERE id = ?").bind(original.versionId).first<{ replaced_at: number }>())!.replaced_at;
    const restoredAgain = await callWorker(`${trashPath}/${original.versionId}/restore`, { method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ fileName: "再次恢复.pdf", expectedReplacedAt: secondStamp }) });
    expect(restoredAgain.status).toBe(200);
    expect((await restoredAgain.json() as { scoreId: string }).scoreId).not.toBe(target);
  });

  it("expires and purges replaced PDF files without altering the current PDF", async () => {
    const { adminCookie, choirId } = await createAdminChoir();
    const original = await upload(choirId, adminCookie, "保留当前.pdf", createMinimalPdf(400, 400));
    const path = `/api/choirs/${choirId}/scores/${original.id}`;
    const headers = { cookie: adminCookie };
    const staged = await callWorker(`${path}/versions`, uploadRequest(createMinimalPdf(500, 600), adminCookie, "新谱.pdf", 1));
    const next = (await staged.json() as { version: { id: string } }).version;
    expect((await publishVersion(choirId, original.id, next.id, adminCookie, 1)).status).toBe(204);
    const base = `/api/choirs/${choirId}/pdf-trash/${original.versionId}`;
    const stamp = (await env.DB.prepare("SELECT replaced_at FROM score_versions WHERE id = ?").bind(original.versionId).first<{ replaced_at: number }>())!.replaced_at;
    const now = Date.now();
    await env.DB.prepare("UPDATE score_versions SET retention_expires_at = ? WHERE id = ?").bind(now, original.versionId).run();
    expect((await callWorker(base + "/restore", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ fileName: "恢复.pdf", expectedReplacedAt: stamp }) })).status).toBe(404);
    await env.DB.prepare("UPDATE score_versions SET retention_expires_at = ? WHERE id = ?").bind(now + 86400000, original.versionId).run();
    expect((await callWorker(base + "/purge", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ confirm: true }) })).status).toBe(204);
    expect(await (await callWorker(`/api/choirs/${choirId}/pdf-trash`, { headers })).json()).toEqual({ files: [] });
    expect((await callWorker(`${path}/pdf`, { headers })).headers.get("X-Score-Version")).toBe(next.id);
    expect((await callWorker(base + "/restore", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ fileName: "恢复.pdf", expectedReplacedAt: stamp }) })).status).toBe(404);
  });

  it("stages, cancels, publishes and rolls back with revision and retention guards", async () => {
    const { adminCookie, choirId, joinCode } = await createAdminChoir();
    const guestCookie = await createGuestCookie(joinCode!);
    const original = await upload(choirId, adminCookie, "原版.pdf", createMinimalPdf(400, 400));
    const path = `/api/choirs/${choirId}/scores/${original.id}`;
    const headers = { cookie: adminCookie };
    const history = async () => scoreVersionHistorySchema.parse(await (await callWorker(`${path}/versions`, { headers })).json());
    const current = async () => (await callWorker(`${path}/pdf`, { headers })).headers.get("X-Score-Version");
    const stage = async (revision: number) => {
      const response = await callWorker(`${path}/versions`, uploadRequest(createMinimalPdf(500, 600), adminCookie, "候选.pdf", revision));
      expect(response.status).toBe(201);
      return (await response.json() as { version: { id: string; versionNumber: number } }).version;
    };
    const first = await stage(1);
    expect(await current()).toBe(original.versionId);
    expect(await history()).toMatchObject({ revision: 1, versions: [{ id: original.versionId }] });
    expect((await callWorker(`${path}/versions/${first.id}/pdf`, { headers: { cookie: guestCookie } })).status).toBe(404);
    expect((await callWorker(`${path}/versions/${first.id}/pdf`, { headers })).status).toBe(200);
    expect((await publishVersion(choirId, original.id, first.id, guestCookie, 1)).status).toBe(403);
    expect((await callWorker(`${path}/versions/${first.id}`, { method: "DELETE", headers })).status).toBe(204);
    expect((await callWorker(`${path}/versions/${first.id}`, { method: "DELETE", headers })).status).toBe(204);
    expect((await publishVersion(choirId, original.id, first.id, adminCookie, 1)).status).toBe(409);
    expect(await current()).toBe(original.versionId);
    const second = await stage(1);
    const competing = await stage(1);
    expect(second.versionNumber).toBe(3);
    const race = await Promise.all([
      publishVersion(choirId, original.id, second.id, adminCookie, 1),
      publishVersion(choirId, original.id, competing.id, adminCookie, 1),
    ]);
    expect(race.map((response) => response.status).sort()).toEqual([204, 409]);
    const winner = race[0].status === 204 ? second : competing;
    expect((await publishVersion(choirId, original.id, winner.id, adminCookie, 1)).status).toBe(204);
    expect(await history()).toMatchObject({
      revision: 2,
      currentVersionId: winner.id,
      versions: [
        { id: winner.id, retentionExpiresAt: null },
        { id: original.versionId, retentionExpiresAt: expect.any(Number) },
      ],
    });
    expect((await publishVersion(choirId, original.id, original.versionId, adminCookie, 2)).status).toBe(204);
    expect(await history()).toMatchObject({ revision: 3, currentVersionId: original.versionId });
    // ABA: returning to the original PDF cannot make an old publication valid again.
    expect((await publishVersion(choirId, original.id, competing.id, adminCookie, 1)).status).toBe(409);
    expect((await callWorker(`${path}/versions`, uploadRequest(createMinimalPdf(10, 10), adminCookie, "旧窗口.pdf", 1))).status).toBe(409);
    const expiring = await stage(3);
    await env.DB.prepare("UPDATE score_versions SET candidate_expires_at = ? WHERE id = ?").bind(Date.now() - 1, expiring.id).run();
    expect((await publishVersion(choirId, original.id, expiring.id, adminCookie, 3)).status).toBe(409);
    expect((await callWorker(`${path}/versions/${expiring.id}/pdf`, { headers })).status).toBe(404);
    await env.DB.prepare("UPDATE score_versions SET retention_expires_at = ? WHERE id = ?").bind(Date.now() - 1, winner.id).run();
    expect((await publishVersion(choirId, original.id, winner.id, adminCookie, 3)).status).toBe(409);
    const failingBucket = new Proxy(env.SCORES_BUCKET, { get(target, property) {
      if (property === "delete") return async () => { throw new Error("simulated_storage_failure"); };
      const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value;
    } });
    await expect(cleanupScoreStorage({ ...env, SCORES_BUCKET: failingBucket })).rejects.toThrow("simulated_storage_failure");
    await cleanupScoreStorage(env);
    await cleanupScoreStorage(env);
    expect(await current()).toBe(original.versionId);
    expect(await history()).toMatchObject({ versions: [{ id: original.versionId }] });
    expect((await callWorker(`${path}/versions/${winner.id}/pdf`, { headers })).status).toBe(404);
  });

  it("stores readable document metadata and original bytes without inspecting every page", async () => {
    const { adminCookie, choirId } = await createAdminChoir();
    const broken = new TextEncoder().encode(`%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R 99 0 R 4 0 R] /Count 3 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj
4 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj
trailer << /Root 1 0 R >>
%%EOF`);
    const response = await callWorker(`/api/choirs/${choirId}/scores`, uploadRequest(broken, adminCookie, "中间页损坏.pdf"));
    expect(response.status).toBe(201);
    const { score } = await response.json() as { score: { id: string; currentVersion: { pageCount: number } } };
    expect(score.currentVersion.pageCount).toBeGreaterThan(0);
    const path = `/api/choirs/${choirId}/scores/${score.id}`;
    const original = await callWorker(`${path}/pdf`, { headers: { cookie: adminCookie } });
    expect(new Uint8Array(await original.arrayBuffer())).toEqual(broken);
    const replacement = await callWorker(`${path}/versions`, uploadRequest(broken, adminCookie, "候选.pdf", 1));
    expect(replacement.status).toBe(201);
    const list = await callWorker(`/api/choirs/${choirId}/scores`, { headers: { cookie: adminCookie } });
    expect(await list.json()).toMatchObject({ storage: { usedBytes: broken.byteLength * 2 } });
  });

  it("keeps member priority while enforcing guest and membership revocation", async () => {
    const { adminCookie, choirId, joinCode } = await createAdminChoir();
    const guestCookie = await createGuestCookie(joinCode!);
    const preparedSql: string[] = [];
    const observedDatabase = new Proxy(env.DB, {
      get(target, property) {
        if (property === "prepare") {
          return (sql: string) => {
            preparedSql.push(sql);
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const observedEnvironment = new Proxy(env, {
      get(target, property) {
        return property === "DB"
          ? observedDatabase
          : Reflect.get(target, property, target);
      },
    });
    const measuredGuestBootstrap = await callWorker(
      `/api/choirs/${choirId}/bootstrap`,
      { headers: { cookie: guestCookie } },
      observedEnvironment,
    );
    expect(measuredGuestBootstrap.status).toBe(200);
    expect(preparedSql).toHaveLength(1);
    expect(preparedSql[0]).toMatch(/LEFT JOIN memberships[\s\S]*LEFT JOIN scores/);
    expect(measuredGuestBootstrap.headers.get("Server-Timing")).toMatch(
      /auth;dur=.*access;dur=.*d1;dur=.*total;dur=/,
    );
    const nonmember = await registerWithPassword({
      callWorker,
      email: "score-nonmember@example.test",
      latestOtp: () => deliveredOtp,
    });

    const memberPriority = await callWorker(`/api/choirs/${choirId}/bootstrap`, {
      headers: { cookie: `${adminCookie}; ${guestCookie}` },
    });
    expect(memberPriority.headers.get("set-cookie")).toContain("same_page_guest=;");
    expect(await memberPriority.json()).toMatchObject({
      permissions: { capabilities: effectiveCapabilities(true, emptyPermissions(), emptyPermissions()), access: "membership" },
    });

    const guestFallback = await callWorker(`/api/choirs/${choirId}/bootstrap`, {
      headers: { cookie: `${nonmember.cookie}; ${guestCookie}` },
    });
    const fallbackCookies = guestFallback.headers.getSetCookie();
    expect(fallbackCookies.some(cookie => cookie.startsWith("same_page_guest="))).toBe(false);
    expect(fallbackCookies.some(cookie => cookie.includes("Max-Age=15552000"))).toBe(true);
    expect(await guestFallback.json()).toMatchObject({
      permissions: { capabilities: noCapabilities(), access: "guest" },
    });

    const readScores = (cookie: string) => callWorker(
      `/api/choirs/${choirId}/scores`, { headers: { cookie } }, observedEnvironment,
    );
    for (const [cookie, capabilities] of [
      [guestCookie, noCapabilities()],
      [`${nonmember.cookie}; ${guestCookie}`, noCapabilities()],
      [`${adminCookie}; ${guestCookie}`, effectiveCapabilities(true, emptyPermissions(), emptyPermissions())],
    ] as const) {
      preparedSql.length = 0;
      const list = await readScores(cookie);
      expect(list.status).toBe(200);
      expect(await list.json()).toMatchObject({ permissions: { capabilities } });
      // Exclude the route-wide purge check and the list's storage projection.
      const accessReads = preparedSql.filter(sql =>
        /FROM (choirs|memberships)\b/i.test(sql) && !/storage_used_bytes|purged_at IS NOT NULL/i.test(sql));
      expect(accessReads).toHaveLength(1);
    }

    const rotation = await callWorker(`/api/choirs/${choirId}/join-code/rotate`, {
      method: "POST",
      headers: { cookie: adminCookie },
    });
    const rotated = (await rotation.json()) as { joinCode: string };
    expect(rotation.status).toBe(200);
    expect(
      (await callWorker(`/api/choirs/${choirId}/bootstrap`, {
        headers: { cookie: guestCookie },
      })).status,
    ).toBe(403);

    expect((await readScores(guestCookie)).status).toBe(403);
    const currentGuestCookie = await createGuestCookie(rotated.joinCode);
    const successor = await env.DB.prepare("SELECT id FROM user WHERE email = 'score-nonmember@example.test'").first<{ id: string }>();
    // Keep an administrator while testing revocation of the original member.
    await env.DB.prepare("INSERT INTO memberships (id, choir_id, user_id, display_name) VALUES (?, ?, ?, '接任拥有者')")
      .bind(crypto.randomUUID(), choirId, successor!.id).run();
    await env.DB.prepare("UPDATE choirs SET owner_membership_id = (SELECT id FROM memberships WHERE choir_id = ? AND user_id = ?) WHERE id = ?").bind(choirId, successor!.id, choirId).run();
    await env.DB.prepare("UPDATE memberships SET status = 'removed' WHERE choir_id = ? AND user_id <> ?")
      .bind(choirId, successor!.id).run();
    expect(
      (await callWorker(`/api/choirs/${choirId}/bootstrap`, {
        headers: { cookie: adminCookie },
      })).status,
    ).toBe(403);
    const removedMemberGuestFallback = await callWorker(
      `/api/choirs/${choirId}/bootstrap`,
      { headers: { cookie: `${adminCookie}; ${currentGuestCookie}` } },
    );
    expect(removedMemberGuestFallback.status).toBe(403);
    expect((await readScores(`${adminCookie}; ${currentGuestCookie}`)).status).toBe(403);
  });

  it("moves files to trash, resolves restore conflicts, and automatically purges expired data", async () => {
    const { adminCookie, choirId, joinCode } = await createAdminChoir();
    const guestCookie = await createGuestCookie(joinCode!);
    const original = await upload(
      choirId,
      adminCookie,
      "同名.pdf",
      createMinimalPdf(612, 792),
    );
    const trashLayer = await env.DB.prepare(
      "SELECT id FROM annotation_layers WHERE score_id = ? AND default_slot = 'E'",
    ).bind(original.id).first<{ id: string }>();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO annotation_objects
          (id, choir_id, score_id, layer_id, version, deleted, payload_json,
           created_by_display_name, updated_by_display_name, created_at, updated_at)
         VALUES ('trash-annotation', ?, ?, ?, 1, 0, ?,
                 '管理员', '管理员', 1, 1)`,
      ).bind(
        choirId,
        original.id,
        trashLayer!.id,
        JSON.stringify({ kind: "text", pageNumber: 1, x: 0.1, y: 0.1, fontScale: 0.024, text: "保留" }),
      ),
    ]);
    const historicalPdf = createMinimalPdf(595, 842);
    const historicalUpload = await callWorker(
      `/api/choirs/${choirId}/scores/${original.id}/versions`,
      uploadRequest(historicalPdf, adminCookie, "replacement.pdf"),
    );
    expect(historicalUpload.status).toBe(201);
    const historical = await historicalUpload.json() as { version: { id: string } };
    expect((await publishVersion(choirId, original.id, historical.version.id, adminCookie, 1)).status).toBe(204);
    await env.DB.prepare(
      "UPDATE score_versions SET retention_expires_at = ? WHERE id = ?",
    )
      .bind(Date.now() - 1, original.versionId)
      .run();

    const trashResponse = await callWorker(
      `/api/choirs/${choirId}/scores/${original.id}`,
      { method: "DELETE", headers: { cookie: adminCookie } },
    );
    expect(trashResponse.status).toBe(204);
    expect((await env.SCORES_BUCKET.list()).objects).toHaveLength(2);
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE choirs SET storage_used_bytes = storage_used_bytes + 100 WHERE id = ?",
      ).bind(choirId),
      env.DB.prepare(
        `INSERT INTO score_versions
          (id, choir_id, score_id, version_number, object_key, size_bytes,
           sha256, page_count, state, created_at)
         VALUES ('abandoned-trash-upload', ?, ?, 3, ?, 100, ?, 1, 'pending', ?)`,
      ).bind(
        choirId,
        original.id,
        `choirs/${choirId}/scores/${original.id}/versions/abandoned-trash-upload.pdf`,
        "b".repeat(64),
        Date.now() - 2 * 60 * 60 * 1000,
      ),
    ]);
    await cleanupScoreStorage(env);
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS count FROM score_versions WHERE score_id = ?")
        .bind(original.id)
        .first(),
    ).toEqual({ count: 2 });
    expect(
      await env.DB.prepare("SELECT id FROM score_versions WHERE id = 'abandoned-trash-upload'")
        .first(),
    ).toBeNull();

    const guestList = await callWorker(`/api/choirs/${choirId}/scores`, {
      headers: { cookie: guestCookie },
    });
    expect(await guestList.json()).toMatchObject({ scores: [] });
    const status = await callWorker(
      `/api/choirs/${choirId}/scores/${original.id}/status`,
      { headers: { cookie: guestCookie } },
    );
    expect(await status.json()).toMatchObject({ state: "trashed" });
    const bootstrap = await callWorker(
      `/api/choirs/${choirId}/scores/${original.id}/sync`,
      { headers: { cookie: guestCookie } },
    );
    expect(await bootstrap.json()).toMatchObject({ state: "trashed" });
    const trashedPdf = await callWorker(
      `/api/choirs/${choirId}/scores/${original.id}/pdf`,
      { headers: { cookie: guestCookie } },
    );
    expect(trashedPdf.status).toBe(404);

    const replacement = await upload(
      choirId,
      adminCookie,
      "同名.pdf",
      createMinimalPdf(500, 500),
    );
    const restoreConflict = await callWorker(
      `/api/choirs/${choirId}/scores/${original.id}/restore`,
      { method: "POST", headers: { cookie: adminCookie } },
    );
    expect(restoreConflict.status).toBe(409);
    expect(await restoreConflict.json()).toEqual({ error: "filename_conflict" });

    expect(
      (await renameScore(choirId, original.id, adminCookie, "同名（恢复）.pdf")).status,
    ).toBe(200);
    expect(
      (
        await callWorker(`/api/choirs/${choirId}/scores/${original.id}/restore`, {
          method: "POST",
          headers: { cookie: adminCookie },
        })
      ).status,
    ).toBe(204);

    await callWorker(`/api/choirs/${choirId}/scores/${original.id}`, {
      method: "DELETE",
      headers: { cookie: adminCookie },
    });
    const expiredAt = Date.now() - 1;
    await env.DB.prepare(
      "UPDATE scores SET trashed_at = ?, trash_expires_at = ? WHERE id = ?",
    )
      .bind(expiredAt - 1, expiredAt, original.id)
      .run();
    await cleanupScoreStorage(env);
    expect(
      await env.DB.prepare("SELECT id FROM scores WHERE id = ?").bind(original.id).first(),
    ).toBeNull();
    expect(
      await env.DB.prepare("SELECT id FROM score_versions WHERE score_id = ?")
        .bind(original.id)
        .first(),
    ).toBeNull();
    expect(
      await env.DB.prepare("SELECT id FROM annotation_objects WHERE score_id = ?")
        .bind(original.id)
        .first(),
    ).toBeNull();
    expect(
      (await env.SCORES_BUCKET.list()).objects.map((object) => object.key),
    ).toHaveLength(1);
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS count FROM score_object_deletions").first(),
    ).toEqual({ count: 0 });

    const activeList = await callWorker(`/api/choirs/${choirId}/scores`, {
      headers: { cookie: adminCookie },
    });
    expect(await activeList.json()).toMatchObject({
      scores: [{ id: replacement.id, fileName: "同名.pdf" }],
    });
  });
});

async function upload(
  choirId: string,
  cookie: string,
  fileName: string,
  data: Uint8Array,
) {
  const response = await callWorker(
    `/api/choirs/${choirId}/scores`,
    uploadRequest(data, cookie, fileName),
  );
  expect(response.status).toBe(201);
  const payload = (await response.json()) as {
    score: { id: string; fileName: string; currentVersion: { id: string } };
  };
  expect(payload.score.fileName).toBe(fileName);
  return { id: payload.score.id, versionId: payload.score.currentVersion.id };
}

function renameScore(choirId: string, scoreId: string, cookie: string, fileName: string) {
  return callWorker(`/api/choirs/${choirId}/scores/${scoreId}`, {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ fileName }),
  });
}

async function createAdminChoir() {
  const { cookie: adminCookie, userId } = await seedSession("score-admin@example.test");
  const provisioned = await provisionChoir({
    binding: env.DB,
    ownerUserId: userId,
    ownerDisplayName: "管理员",
    inviteSecret: env.INVITE_SECRET,
  });
  return {
    adminCookie,
    choirId: provisioned.choirId,
    joinCode: provisioned.joinCode,
  };
}

async function createGuestCookie(joinCode: string) {
  const response = await callWorker("/api/guest/session", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "CF-Connecting-IP": "192.0.2.10",
    },
    body: JSON.stringify({ admission: "invite", joinCode }),
  });
  expect(response.status).toBe(200);
  return cookieFrom(response);
}

function uploadRequest(data: Uint8Array, cookie: string, fileName: string, revision = 1, uploadId?: string): RequestInit {
  const form = new FormData();
  form.set("expectedRevision", String(revision));
  if (uploadId) form.set("uploadId", uploadId);
  form.set("file", new File([data], fileName, { type: "application/pdf" }));
  return { method: "POST", headers: { cookie }, body: form };
}

function createMinimalPdf(width: number, height: number): Uint8Array {
  const encoder = new TextEncoder();
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] >>\nendobj\n`,
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const object of objects) {
    offsets.push(encoder.encode(body).byteLength);
    body += object;
  }
  const xrefOffset = encoder.encode(body).byteLength;
  body += `xref\n0 4\n0000000000 65535 f \n${offsets
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return encoder.encode(body);
}

async function clearBucket() {
  let cursor: string | undefined;
  do {
    const listed = await env.SCORES_BUCKET.list({ cursor });
    await env.SCORES_BUCKET.delete(listed.objects.map((object) => object.key));
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
}

async function callWorker(
  path: string,
  init: RequestInit = {},
  runtimeEnvironment: typeof env = env,
) {
  const context = createExecutionContext();
  const response = await worker.fetch(
    new Request(`https://same-page.test${path}`, init),
    runtimeEnvironment,
    context,
  );
  await waitOnExecutionContext(context);
  return response;
}

function publishVersion(choirId: string, scoreId: string, versionId: string, cookie: string, expectedRevision: number) {
  return callWorker(`/api/choirs/${choirId}/scores/${scoreId}/versions/${versionId}/publish`, {
    method: "POST", headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ expectedRevision }),
  });
}

it("deletes exactly the confirmed tree and queues only its files", async () => {
  const { adminCookie, choirId } = await createAdminChoir();
  const owner = await env.DB.prepare("SELECT user_id FROM memberships WHERE choir_id = ?").bind(choirId).first<string>("user_id");
  const score = await upload(choirId, adminCookie, "A.pdf", createMinimalPdf(200, 200));
  const headers = { cookie: adminCookie, "x-same-page-owner-user-id": owner!, "content-type": "application/json" };
  const path = `/api/choirs/${choirId}/materials`;
  const request = (method: string, suffix: string, body?: object) =>
    callWorker(path + suffix, { method, headers, body: JSON.stringify(body) });
  const root = crypto.randomUUID(), sub = crypto.randomUUID();
  const add = async (item: object) => expect((await request("POST", "", item)).status).toBe(201);
  await add({ id: root, kind: "folder", name: "资料", parentId: null });
  await add({ id: sub, kind: "folder", name: "排练", parentId: root });
  await add({ id: crypto.randomUUID(), kind: "score", scoreId: score.id, parentId: sub });
  const preview = async (selection?: { parentId: string | null; ids: string[] }) => {
    const response = selection ? await request("POST", "/removal", selection) : await request("GET", "/" + root + "/removal");
    const items = await response.json<{ id: string; parentId: string | null; updatedAt: number; kind: string; scoreId: string | null; isSetlist: number }[]>();
    return { requestId: crypto.randomUUID(), previous: items.map(row => [row.id, row.parentId, row.updatedAt, row.kind, row.scoreId, row.isSetlist]) };
  };
  // Reordering two occurrences of the same score changes neither their IDs nor their versions.
  const list = crypto.randomUUID(), note = crypto.randomUUID(), a = crypto.randomUUID(), b = crypto.randomUUID();
  await add({ id: list, parentId: sub, kind: "folder", name: "联排", isSetlist: true });
  await add({ id: note, parentId: sub, kind: "text", name: "说明", text: "内容" });
  for (const id of [a, b]) await add({ id, parentId: list, kind: "score", scoreId: score.id });
  const pair = { parentId: sub, ids: [list, note] };
  const oldPair = await preview(pair);
  const oldTree = await preview();
  expect((await request("PUT", "/order", { parentId: list, previous: [a, b], order: [b, a] })).status).toBe(204);
  expect((await request("POST", "/remove", { selection: pair, ...oldPair })).status).toBe(409);
  expect((await request("DELETE", "/" + root + "/tree", oldTree)).status).toBe(409);
  const reordered = await preview(pair);
  expect(reordered.previous).toHaveLength(4);
  expect(reordered.previous.filter(row => row[1] === list).map(row => row[0])).toEqual([b, a]);
  expect((await request("POST", "/remove", { selection: pair, ...reordered })).status).toBe(204);
  const used = () => env.DB.prepare("SELECT storage_used_bytes FROM choirs WHERE id = ?").bind(choirId).first<number>("storage_used_bytes");
  const initial = (await used())!;
  const file = async (parent: string | null) => {
    const id = crypto.randomUUID();
    const contents = new TextEncoder().encode("abc");
    expect((await callWorker(path + "/file/" + id + "?name=test.txt" + (parent ? "&folder=" + parent : ""), {
      method: "PUT", body: contents,
      headers: { ...headers, "content-type": "application/octet-stream", "content-length": "3" },
    })).status).toBe(201);
    return (await env.DB.prepare("SELECT object_key FROM drive_materials WHERE choir_id = ? AND id = ?")
      .bind(choirId, id).first<string>("object_key"))!;
  };
  const outside = await file(null);
  const first = await file(root);
  const sibling = crypto.randomUUID();
  await add({ id: sibling, parentId: null, kind: "text", name: "说明", text: "内容" });
  const selection = { parentId: null, ids: [root, sibling] };
  const batch = { selection, ...await preview(selection) };
  expect(batch.previous).toHaveLength(5);
  const stale = await preview();
  const second = await file(sub);
  expect((await request("POST", "/remove", batch)).status).toBe(409);
  expect(await env.DB.prepare("SELECT id FROM drive_materials WHERE id = ?").bind(sibling).first()).toEqual({ id: sibling });
  const remove = (body: object) => request("DELETE", "/" + root + "/tree", body);
  expect((await remove(stale)).status).toBe(409);
  const beforeRename = await preview();
  expect((await request("PATCH", "/" + sub, { name: "临时修改" })).status).toBe(204);
  expect((await remove(beforeRename)).status).toBe(409);
  expect(await used()).toBe(initial + 9);
  const fresh = await preview();
  expect(fresh.previous).toHaveLength(5);
  const response = await remove(fresh);
  expect(response.status).toBe(204);
  expect(response.headers.get("X-Same-Page-Removal-Id")).toBe(fresh.requestId);
  expect((await remove(fresh)).status).toBe(409);
  expect((await request("GET", "?folder=" + sub)).status).toBe(404);
  expect(await used()).toBe(initial + 3);
  const queued = await env.DB.prepare("SELECT object_key FROM score_object_deletions").all<{ object_key: string }>();
  expect(queued.results.map(row => row.object_key).sort()).toEqual([first, second].sort());
  const pdf = await env.DB.prepare("SELECT object_key FROM score_versions WHERE id = ?").bind(score.versionId).first<string>("object_key");
  await drainObjectDeletionQueue(env.DB, env.SCORES_BUCKET);
  for (const key of [first, second]) expect(await env.SCORES_BUCKET.head(key)).toBeNull();
  for (const key of [outside, pdf!]) expect(await env.SCORES_BUCKET.head(key)).not.toBeNull();
  expect(await env.DB.prepare("SELECT id FROM scores WHERE id = ? AND trashed_at IS NULL").bind(score.id).first()).toEqual({ id: score.id });
});

it("limits a setlist arranger to lists and their references, including after revocation", async () => {
  const { adminCookie, choirId, joinCode } = await createAdminChoir();
  const score = await upload(choirId, adminCookie, "A.pdf", createMinimalPdf(200, 200));
  const { cookie } = await registerWithPassword({ callWorker, email: "arrange@example.test", latestOtp: () => deliveredOtp });
  const joined = await callWorker("/api/choirs/join", { method: "POST", headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ admission: "invite", joinCode, displayName: "排练" }) });
  const { membership } = await joined.json<{ membership: { id: string } }>();
  const userId = await env.DB.prepare("SELECT user_id FROM memberships WHERE id = ?").bind(membership.id).first<string>("user_id");
  const path = `/api/choirs/${choirId}/materials`;
  const write = async (method: string, suffix: string, body?: object, identity = userId!) =>
    (await callWorker(path + suffix, { method, headers: { cookie, "content-type": "application/json", "x-same-page-owner-user-id": identity }, body: JSON.stringify(body) })).status;
  const parentId = crypto.randomUUID(), a = crypto.randomUUID(), b = crypto.randomUUID();
  const list = { id: parentId, parentId: null, kind: "folder", name: "音乐会", isSetlist: true };
  expect(await write("POST", "", list)).toBe(403);
  await env.DB.prepare("UPDATE memberships SET arrange_setlists = 1 WHERE id = ?").bind(membership.id).run();
  expect(await write("POST", "", list, "another-account")).toBe(403);
  expect(await write("POST", "", { ...list, isSetlist: false })).toBe(403);
  expect(await write("POST", "", list)).toBe(201);
  expect(await write("PATCH", "/" + parentId, { name: "周末" })).toBe(204);
  expect(await write("POST", "/scores", { parentId, references: [{ id: a, scoreId: score.id }] })).toBe(200);
  expect(await write("POST", "", { parentId, id: b, kind: "score", scoreId: score.id })).toBe(201);
  expect(await write("PUT", "/order", { parentId, previous: [a, b], order: [b, a] })).toBe(204);
  expect(await write("DELETE", "/" + a)).toBe(204);
  expect(await write("GET", "/" + parentId + "/removal")).toBe(403);
  expect(await write("DELETE", "/" + parentId + "/tree", {})).toBe(403);
  expect(await write("POST", "/removal", { parentId: null, ids: [parentId] })).toBe(403);
  expect(await write("POST", "/remove", {})).toBe(403);
  expect(await write("DELETE", "/" + parentId + "?setlist=1")).toBe(403);
  expect((await callWorker(`/api/choirs/${choirId}/scores/${score.id}`, { method: "DELETE", headers: { cookie } })).status).toBe(403);
  await env.DB.prepare("UPDATE memberships SET arrange_setlists = 0 WHERE id = ?").bind(membership.id).run();
  expect(await write("DELETE", "/" + b)).toBe(403);
  expect((await callWorker(path + "?folder=" + parentId, { headers: { cookie } })).status).toBe(200);
});

it("enforces independent upload, modification and trash/restore permissions", async () => {
  const { adminCookie, choirId, joinCode } = await createAdminChoir();
  const registration = await registerWithPassword({ callWorker, email: "file-operator@example.test", latestOtp: () => deliveredOtp });
  const cookie = registration.cookie;
  const joined = await callWorker("/api/choirs/join", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ admission: "invite", joinCode, displayName: "文件操作员" }) });
  expect(joined.status).toBe(201);
  const member = (await joined.json() as { membership: { id: string } }).membership;
  let revision = 0;
  const grant = async (operations: string[]) => {
    const response = await callWorker(`/api/choirs/${choirId}/memberships/${member.id}/permissions`, { method: "PUT", headers: { cookie: adminCookie, "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: revision++, operations: { operations, sharedLayers: [] }, management: { operations: [], sharedLayers: [] } }) });
    expect(response.status).toBe(204);
  };
  const pdf = createMinimalPdf(200, 200);
  await grant(["uploadFiles"]);
  const score = await upload(choirId, cookie, "独立权限.pdf", pdf);
  const base = `/api/choirs/${choirId}/scores/${score.id}`;
  expect((await renameScore(choirId, score.id, cookie, "改名.pdf")).status).toBe(403);
  expect((await callWorker(`${base}/versions`, uploadRequest(pdf, cookie, "候选.pdf"))).status).toBe(403);
  expect((await callWorker(base, { method: "DELETE", headers: { cookie } })).status).toBe(403);
  await grant(["modifyFiles"]);
  expect((await callWorker(`/api/choirs/${choirId}/scores`, uploadRequest(pdf, cookie, "新增.pdf"))).status).toBe(403);
  expect((await renameScore(choirId, score.id, cookie, "改名.pdf")).status).toBe(200);
  const candidate = await callWorker(`${base}/versions`, uploadRequest(pdf, cookie, "候选.pdf"));
  expect(candidate.status).toBe(201);
  const version = (await candidate.json() as { version: { id: string } }).version;
  expect((await callWorker(`${base}/versions/${version.id}/pdf`, { headers: { cookie } })).status).toBe(200);
  expect((await callWorker(`${base}/versions/${version.id}`, { method: "DELETE", headers: { cookie } })).status).toBe(204);
  expect((await callWorker(base, { method: "DELETE", headers: { cookie } })).status).toBe(403);
  await grant(["trashFiles"]);
  expect((await callWorker(`${base}/versions`, { headers: { cookie } })).status).toBe(403);
  expect((await callWorker(base, { method: "DELETE", headers: { cookie } })).status).toBe(204);
  expect((await callWorker(`${base}/restore`, { method: "POST", headers: { cookie } })).status).toBe(204);
});
