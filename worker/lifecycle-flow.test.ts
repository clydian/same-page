import { setupNetwork } from "@msw/cloudflare";
import { env } from "cloudflare:workers";
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { userLifecycleSchema } from "../src/shared/lifecycle";
import worker from "./index";
import { provisionChoir } from "./choirs/provision";
import { cleanupLifecycles, RECOVERY_PERIOD_MS } from "./lifecycle/cleanup";
import { cookieFrom, registerWithPassword, signInWithPassword } from "./test/auth";

const network = setupNetwork();
let otp = "";
beforeAll(() => network.enable());
afterAll(() => network.disable());
afterEach(() => network.resetHandlers());
beforeEach(async () => {
  network.use(http.post("https://api.resend.com/emails", async ({ request }) => {
    otp = (await request.json() as { text: string }).text.match(/验证码：([0-9]{6})/)?.[1] ?? "";
    return HttpResponse.json({ id: "mail" });
  }));
  await env.DB.batch(["DELETE FROM choirs", "DELETE FROM user", "DELETE FROM verification", "DELETE FROM rate_limits"].map((sql) => env.DB.prepare(sql)));
});
const callWorker = async (path: string, init?: RequestInit) => {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(`https://same-page.test${path}`, init), env, ctx);
  await waitOnExecutionContext(ctx); return response;
};
const post = (path: string, cookie: string, body: unknown = {}) => callWorker(path, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
async function person(email: string) {
  const registration = await registerWithPassword({ callWorker, email, latestOtp: () => otp });
  const row = await env.DB.prepare("SELECT id FROM user WHERE email = ?").bind(email).first<{ id: string }>();
  return { id: row!.id, email, cookie: registration.cookie };
}
async function reauthenticate(user: Awaited<ReturnType<typeof person>>) {
  expect((await post("/api/user/lifecycle/reauthenticate", user.cookie, { expectedUserId: user.id })).status).toBe(204);
  const login = await signInWithPassword({ callWorker, email: user.email });
  expect(login.status).toBe(200);
  return cookieFrom(login);
}
const state = async (cookie: string) => {
  const response = await callWorker("/api/user/lifecycle", { headers: { cookie } });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return userLifecycleSchema.parse(await response.json());
};
async function drive(admin: Awaited<ReturnType<typeof person>>, member?: Awaited<ReturnType<typeof person>>) {
  const { choirId } = await provisionChoir({ binding: env.DB, ownerUserId: admin.id, ownerDisplayName: "管理员甲", inviteSecret: env.INVITE_SECRET });
  if (member) await env.DB.prepare("INSERT INTO memberships (id, choir_id, user_id, display_name) VALUES (?, ?, ?, '成员乙')").bind(crypto.randomUUID(), choirId, member.id).run();
  return choirId;
}

it("transfers unique drive ownership without granting the former owner implicit powers", async () => {
  const owner = await person("owner@example.test"); const member = await person("member@example.test");
  const choirId = await drive(owner, member);
  const target = (await state(member.cookie)).memberships[0];
  expect((await post(`/api/choirs/${choirId}/ownership`, owner.cookie, { membershipId: target.id, confirm: true })).status).toBe(204);
  expect((await post(`/api/choirs/${choirId}/ownership`, owner.cookie, { membershipId: target.id, confirm: true })).status).toBe(403);
  expect((await callWorker(`/api/choirs/${choirId}/join-code`, { headers: { cookie: owner.cookie } })).status).toBe(403);
  expect((await callWorker(`/api/choirs/${choirId}/join-code`, { headers: { cookie: member.cookie } })).status).toBe(200);
});

describe("user and membership lifecycle", () => {
  it("requires a new verification and blocks deletion until every last-admin position is handed off", async () => {
    const admin = await person("admin@example.test"); const member = await person("member@example.test");
    const choirId = await drive(admin, member); await drive(admin);
    expect((await post("/api/user/lifecycle/delete", admin.cookie, { confirm: true, expectedUserId: admin.id })).status).toBe(409);
    const fresh = await reauthenticate(admin);
    expect((await state(fresh)).reauthenticated).toBe(true);
    expect((await post("/api/user/lifecycle/delete", fresh, { confirm: true, expectedUserId: admin.id })).status).toBe(409);
    expect((await state(fresh)).deletion).toBeNull();
    const membership = (await state(member.cookie)).memberships[0];
    expect((await post(`/api/choirs/${choirId}/ownership`, fresh, { membershipId: membership.id, confirm: true })).status).toBe(204);
    // An administrator in another drive is still required.
    expect((await post("/api/user/lifecycle/delete", fresh, { confirm: true, expectedUserId: admin.id })).status).toBe(409);
    expect((await callWorker(`/api/choirs/${choirId}/scores`, { headers: { cookie: fresh } })).status).toBe(200);
  });

  it("revokes sessions, restricts recovery login, restores only matching deletion and retains local-owner identity", async () => {
    const admin = await person("admin@example.test"); const member = await person("member@example.test");
    const choirId = await drive(admin, member);
    await env.DB.prepare("INSERT INTO product_administrators(user_id) VALUES(?)").bind(member.id).run();
    const adminSession = (cookie: string) => callWorker("/api/admin/session", { headers: { cookie } });
    expect((await adminSession(member.cookie)).status).toBe(200);
    const fresh = await reauthenticate(member);
    const wrapped = await post("/api/user/lifecycle/delete", fresh, [{ confirm: true, expectedUserId: member.id }]);
    expect(wrapped.status).toBe(409);
    expect(await wrapped.json()).toEqual({ error: "identity_changed" });
    const unconfirmed = await post("/api/user/lifecycle/delete", fresh, { confirm: "true", expectedUserId: member.id });
    expect(unconfirmed.status).toBe(400);
    expect(await unconfirmed.json()).toEqual({ error: "confirmation_required" });
    expect((await post("/api/user/lifecycle/delete", fresh, { confirm: true, expectedUserId: admin.id })).status).toBe(409);
    expect((await post("/api/user/lifecycle/delete", fresh, { confirm: true, expectedUserId: member.id })).status).toBe(204);
    expect((await callWorker(`/api/choirs/${choirId}/scores`, { headers: { cookie: member.cookie } })).status).toBe(403);
    const login = await signInWithPassword({ callWorker, email: member.email });
    expect((await adminSession(cookieFrom(login))).status).toBe(403);
    const deleted = await state(cookieFrom(login));
    expect(deleted).toMatchObject({
      userId: member.id,
      deletion: { authMethod: "credential" },
      reauthenticated: false,
      methods: ["credential"],
      memberships: [{ choirId, status: "removed", isOwner: 0 }],
    });
    expect((await callWorker(`/api/choirs/${choirId}/scores`, { headers: { cookie: cookieFrom(login) } })).status).toBe(403);
    expect(await (await callWorker("/api/auth/get-session", { headers: { cookie: cookieFrom(login) } })).json()).toBeNull();
    expect((await post("/api/user/lifecycle/restore", admin.cookie, { confirm: true, deletionId: deleted.deletion!.deletionId })).status).toBe(409);
    const memberRow = (await state(cookieFrom(login))).memberships[0];
    expect((await post(`/api/choirs/${choirId}/memberships/${memberRow.id}`, admin.cookie, { action: "restore", expectedRevision: memberRow.revision })).status).toBe(409);
    expect((await post("/api/user/lifecycle/restore", cookieFrom(login), { confirm: true, deletionId: deleted.deletion!.deletionId })).status).toBe(204);
    const restoredLogin = await signInWithPassword({ callWorker, email: member.email });
    expect(await state(cookieFrom(restoredLogin))).toMatchObject({
      deletion: null,
      reauthenticated: false,
      methods: ["credential"],
      memberships: [{ id: memberRow.id, status: "active", isOwner: 0 }],
    });
    await env.DB.prepare("DELETE FROM rate_limits").run();
    const again = await reauthenticate({ ...member, cookie: cookieFrom(restoredLogin) });
    expect((await post("/api/user/lifecycle/delete", again, { confirm: true, expectedUserId: member.id })).status).toBe(204);
    const secondLogin = await signInWithPassword({ callWorker, email: member.email });
    expect((await post("/api/user/lifecycle/restore", cookieFrom(secondLogin), { confirm: true, deletionId: deleted.deletion!.deletionId })).status).toBe(409);
  });

  it("allows exit and administrator recovery with revision guards and no personal-layer authority", async () => {
    const admin = await person("admin@example.test"); const member = await person("member@example.test");
    const outsider = await person("outsider@example.test");
    const choirId = await drive(admin, member);
    const membership = (await state(member.cookie)).memberships[0];
    const path = `/api/choirs/${choirId}/memberships/${membership.id}`;
    expect((await post(path, outsider.cookie, { action: "remove", expectedRevision: 0 })).status).toBe(403);
    expect((await post(path, member.cookie, { action: "remove", expectedRevision: 0 })).status).toBe(204);
    expect((await post(path, member.cookie, { action: "remove", expectedRevision: 0 })).status).toBe(204);
    expect((await callWorker(`/api/choirs/${choirId}/scores`, { headers: { cookie: member.cookie } })).status).toBe(403);
    expect((await post(path, member.cookie, { action: "restore", expectedRevision: 1 })).status).toBe(403);
    expect((await post(path, admin.cookie, { action: "restore", expectedRevision: 1 })).status).toBe(204);
    expect((await post(path, admin.cookie, { action: "remove", expectedRevision: 0 })).status).toBe(409);
    expect((await post(path, member.cookie, { action: "remove", expectedRevision: 2 })).status).toBe(204);
    await env.DB.prepare("UPDATE memberships SET removed_at = ? WHERE id = ?")
      .bind(Date.now() - RECOVERY_PERIOD_MS - 1, membership.id).run();
    for (let run = 0; run < 2; run++) {
      const context = createExecutionContext();
      worker.scheduled(createScheduledController(), env, context);
      await waitOnExecutionContext(context);
    }
    expect((await post(path, admin.cookie, { action: "restore", expectedRevision: 3 })).status).toBe(404);
  });

  it("cleans one batch of expired memberships and only their own layers and preferences per schedule", async () => {
    const owner = await person("cleanup-owner@example.test");
    const firstDrive = await drive(owner);
    const secondDrive = await drive(owner);
    const { choirId: previewDrive } = await provisionChoir({
      binding: env.DB, ownerUserId: owner.id, ownerDisplayName: "管理员甲",
      inviteSecret: env.INVITE_SECRET, guestAdmissionMode: "open", isPreviewEntry: true,
    });
    const now = Date.now();
    const expiredAt = now - RECOVERY_PERIOD_MS - 60_000;
    const recentAt = now - RECOVERY_PERIOD_MS + 60_000;
    const sequence = "WITH RECURSIVE members(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM members WHERE n < 102)";
    await env.DB.batch([
      env.DB.prepare(`${sequence} INSERT INTO user (id, name, email)
        SELECT 'cleanup-user-' || n, '成员', 'cleanup-' || n || '@example.test' FROM members`),
      env.DB.prepare(`${sequence} INSERT INTO memberships (id, choir_id, user_id, display_name, status, removed_at)
        SELECT 'expired-' || n, CASE n WHEN 2 THEN ? ELSE ? END, 'cleanup-user-' || n, '已移除成员', 'removed', ? + n
        FROM members WHERE n <= 101`).bind(secondDrive, firstDrive, expiredAt),
      env.DB.prepare(`INSERT INTO memberships (id, choir_id, user_id, display_name, status, removed_at) VALUES
        ('recent', ?, 'cleanup-user-1', '保留成员', 'removed', ?),
        ('restored', ?, 'cleanup-user-2', '待恢复成员', 'removed', ?),
        ('preview', ?, 'cleanup-user-1', '体验成员', 'removed', ?),
        ('pending-user-deletion', ?, 'cleanup-user-102', '待删除用户', 'removed', ?)`)
        .bind(secondDrive, recentAt, firstDrive, recentAt, previewDrive, expiredAt, firstDrive, expiredAt),
      env.DB.prepare(`INSERT INTO user_lifecycle (user_id, deletion_id, auth_method, deleted_at, expires_at)
        VALUES ('cleanup-user-102', 'pending-deletion', 'credential', ?, ?)`).bind(now, now + RECOVERY_PERIOD_MS),
      ...[firstDrive, secondDrive, previewDrive].map((choirId) => env.DB.prepare(
        "INSERT INTO scores (id, choir_id, file_name, file_name_key, current_version_id) VALUES (?, ?, 'test.pdf', 'test.pdf', ?)",
      ).bind(`score-${choirId}`, choirId, `pdf-${choirId}`)),
      env.DB.prepare(`INSERT INTO score_versions (id, choir_id, score_id, version_number, object_key, size_bytes, sha256, page_count, state)
        SELECT current_version_id, choir_id, id, 1, current_version_id, 1, ?, 1, 'ready' FROM scores`).bind("a".repeat(64)),
    ]);

    const cases = [
      { id: "expired-1", choirId: firstDrive, userId: "cleanup-user-1" },
      { id: "expired-2", choirId: secondDrive, userId: "cleanup-user-2" },
      { id: "expired-101", choirId: firstDrive, userId: "cleanup-user-101" },
      { id: "recent", choirId: secondDrive, userId: "cleanup-user-1" },
      { id: "restored", choirId: firstDrive, userId: "cleanup-user-2" },
      { id: "preview", choirId: previewDrive, userId: "cleanup-user-1" },
      { id: "pending-user-deletion", choirId: firstDrive, userId: "cleanup-user-102" },
    ];
    await env.DB.batch(cases.flatMap(({ id, choirId, userId }) => [
      env.DB.prepare(`INSERT INTO annotation_layers (id, choir_id, score_id, kind, owner_user_id, name, default_color)
        VALUES (?, ?, ?, 'personal', ?, '个人层', '#000000')`).bind(id, choirId, `score-${choirId}`, userId),
      env.DB.prepare(`INSERT INTO user_drive_layer_preferences (user_id, choir_id, slot, subscribed)
        VALUES (?, ?, 'A', 0)`).bind(userId, choirId),
      env.DB.prepare(`INSERT INTO user_score_layer_preferences (user_id, choir_id, score_id, slot, subscribed_override)
        VALUES (?, ?, ?, 'A', 0)`).bind(userId, choirId, `score-${choirId}`),
    ]));
    expect((await post(`/api/choirs/${firstDrive}/memberships/restored`, owner.cookie, {
      action: "restore", expectedRevision: 0,
    })).status).toBe(204);

    const runCleanup = () => {
      const context = createExecutionContext();
      worker.scheduled(createScheduledController(), env, context);
      return waitOnExecutionContext(context);
    };
    const checkRetained = async (retainedIds: string[]) => {
      for (const { id, choirId, userId } of cases) {
        const retained = Number(retainedIds.includes(id));
        expect(await env.DB.prepare(`SELECT
          EXISTS (SELECT 1 FROM memberships WHERE id = ?1) AS membership,
          EXISTS (SELECT 1 FROM annotation_layers WHERE id = ?1) AS layer,
          EXISTS (SELECT 1 FROM user_drive_layer_preferences WHERE user_id = ?2 AND choir_id = ?3) AS drivePreference,
          EXISTS (SELECT 1 FROM user_score_layer_preferences WHERE user_id = ?2 AND choir_id = ?3) AS scorePreference`)
          .bind(id, userId, choirId).first(), id).toEqual({
          membership: retained, layer: retained, drivePreference: retained, scorePreference: retained,
        });
      }
    };
    const protectedIds = ["recent", "restored", "preview", "pending-user-deletion"];
    await runCleanup();
    expect((await env.DB.prepare("SELECT id FROM memberships WHERE id GLOB 'expired-*'").all()).results)
      .toEqual([{ id: "expired-101" }]);
    await checkRetained(["expired-101", ...protectedIds]);
    await runCleanup();
    await checkRetained(protectedIds);
  });

  it("serializes simultaneous member exits so the owner cannot leave", async () => {
    const a = await person("a@example.test"); const b = await person("b@example.test");
    const choirId = await drive(a, b);
    const bMember = (await state(b.cookie)).memberships[0];
    const aMember = (await state(a.cookie)).memberships[0];
    const results = await Promise.all([
      post(`/api/choirs/${choirId}/memberships/${aMember.id}`, a.cookie, { action: "remove", expectedRevision: 0 }),
      post(`/api/choirs/${choirId}/memberships/${bMember.id}`, b.cookie, { action: "remove", expectedRevision: 0 }),
    ]);
    expect(results.map((response) => response.status).sort()).toEqual([204, 409]);
  });

  it("rejects a push revoked between authorization and commit, then accepts the same draft after restoration", async () => {
    const admin = await person("admin@example.test"); const member = await person("member@example.test");
    const choirId = await drive(admin, member);
    const membership = (await state(member.cookie)).memberships[0];
    const scoreId = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO scores (id, choir_id, file_name, file_name_key) VALUES (?, ?, 'test.pdf', 'test.pdf')").bind(scoreId, choirId).run();
    const layers = await callWorker(`/api/choirs/${choirId}/scores/${scoreId}/layers`, { headers: { cookie: member.cookie } });
    const layerId = (await layers.json() as { layers: { id: string }[] }).layers[0].id;
    const operation = { opId: crypto.randomUUID(), annotationId: crypto.randomUUID(), layerId, baseVersion: 0, type: "upsert", payload: { kind: "text", pageNumber: 1, x: 0.2, y: 0.2, fontScale: 0.024, text: "离线草稿" } };
    let intercepted = false;
    const binding = new Proxy(env.DB, { get(target, property) {
      if (property === "batch") return async (statements: D1PreparedStatement[]) => {
        if (!intercepted) {
          intercepted = true;
          expect((await post(`/api/choirs/${choirId}/memberships/${membership.id}`, admin.cookie, { action: "remove", expectedRevision: 0 })).status).toBe(204);
        }
        return target.batch(statements);
      };
      const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value;
    } });
    const request = () => new Request(`https://same-page.test/api/choirs/${choirId}/scores/${scoreId}/annotations/push`, {
      method: "POST", headers: { cookie: member.cookie, "content-type": "application/json", "x-same-page-owner-user-id": member.id }, body: JSON.stringify({ operations: [operation] }),
    });
    const ctx = createExecutionContext();
    const rejected = await worker.fetch(request(), { ...env, DB: binding }, ctx); await waitOnExecutionContext(ctx);
    expect(intercepted).toBe(true); expect(rejected.status).toBe(403);
    expect((await post(`/api/choirs/${choirId}/memberships/${membership.id}`, admin.cookie, { action: "restore", expectedRevision: 1 })).status).toBe(204);
    const acceptedCtx = createExecutionContext();
    const accepted = await worker.fetch(request(), env, acceptedCtx); await waitOnExecutionContext(acceptedCtx);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ results: [{ opId: operation.opId, status: "accepted" }] });
    const adminLayers = await callWorker(`/api/choirs/${choirId}/scores/${scoreId}/layers`, { headers: { cookie: admin.cookie } });
    expect((await adminLayers.json() as { layers: { id: string }[] }).layers.some((layer) => layer.id === layerId)).toBe(false);
  });

  it("purges identity and personal layers but retains shared objects and their pull history", async () => {
    const admin = await person("admin@example.test"); const member = await person("member@example.test");
    const choirId = await drive(admin, member);
    const scoreId = crypto.randomUUID(), shared = crypto.randomUUID(), personal = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO scores (id, choir_id, file_name, file_name_key) VALUES (?, ?, 'test.pdf', 'test.pdf')").bind(scoreId, choirId).run();
    await env.DB.prepare(`INSERT INTO annotation_layers (id, choir_id, score_id, kind, owner_user_id, default_slot, name, default_color)
      VALUES (?, ?, ?, 'shared', NULL, 'E', 'Ensemble', '#000000'), (?, ?, ?, 'personal', ?, NULL, 'Personal', '#000000')`)
      .bind(shared, choirId, scoreId, personal, choirId, scoreId, member.id).run();
    const objectId = crypto.randomUUID();
    await env.DB.prepare(`INSERT INTO annotation_objects (id, choir_id, score_id, layer_id, version, deleted, payload_json,
      created_by_user_id, updated_by_user_id, created_by_display_name, updated_by_display_name, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, '旧名', '旧名', 1, 1)`).bind(objectId, choirId, scoreId, shared,
      JSON.stringify({ kind: "text", pageNumber: 1, x: 0.1, y: 0.2, fontScale: 0.024, text: "保留" }), member.id, member.id).run();
    await env.DB.prepare(`INSERT INTO annotation_sync_operations (op_id, choir_id, score_id, layer_id, annotation_id, actor_user_id,
      base_version, operation_type, payload_hash, status, resulting_version, created_at)
      VALUES ('retained-operation', ?, ?, ?, ?, ?, 0, 'upsert', 'hash', 'accepted', 1, 1)`).bind(choirId, scoreId, shared, objectId, member.id).run();
    const beforePull = await callWorker(`/api/choirs/${choirId}/scores/${scoreId}/annotations`, { headers: { cookie: admin.cookie } });
    const cursor = (await beforePull.json() as { cursor: number }).cursor;
    const fresh = await reauthenticate(member);
    expect((await post("/api/user/lifecycle/delete", fresh, { confirm: true, expectedUserId: member.id })).status).toBe(204);
    const changed = await callWorker(`/api/choirs/${choirId}/scores/${scoreId}/annotations?cursor=${cursor}`, { headers: { cookie: admin.cookie } });
    expect(await changed.json()).toMatchObject({ objects: [{ id: objectId, createdByDisplayName: "成员乙" }] });
    await cleanupLifecycles(env, Date.now() + RECOVERY_PERIOD_MS + 1);
    await cleanupLifecycles(env, Date.now() + RECOVERY_PERIOD_MS + 1);
    expect(await env.DB.prepare("SELECT id FROM user WHERE id = ?").bind(member.id).first()).toBeNull();
    expect(await env.DB.prepare("SELECT id FROM annotation_layers WHERE id = ?").bind(personal).first()).toBeNull();
    expect(await env.DB.prepare("SELECT created_by_display_name, created_by_user_id FROM annotation_objects WHERE id = ?").bind(objectId).first()).toEqual({ created_by_display_name: "成员乙", created_by_user_id: null });
    expect(await env.DB.prepare("SELECT actor_user_id FROM annotation_sync_operations WHERE op_id = 'retained-operation'").first()).toEqual({ actor_user_id: null });
    const pull = await callWorker(`/api/choirs/${choirId}/scores/${scoreId}/annotations`, { headers: { cookie: admin.cookie } });
    expect(pull.status).toBe(200);
    expect(await pull.json()).toMatchObject({ objects: [{ id: objectId, createdByDisplayName: "成员乙" }] });
  });
});

it("updates only the caller's drive display name and guards administrator renaming with revisions", async () => {
  const admin = await person("rename-admin@example.test");
  const member = await person("rename-member@example.test");
  const choirId = await drive(admin, member);
  const otherId = await drive(admin, member);
  const settings = async (id: string, cookie: string) => (await callWorker(`/api/choirs/${id}/settings`, { headers: { cookie } })).json() as Promise<{ name: string; nameRevision: number; displayName: string; membershipRevision: number }>;
  const before = await settings(choirId, member.cookie);
  expect(before.displayName).toBe("成员乙");
  const patch = (path: string, cookie: string, body: unknown) => callWorker(path, { method: "PATCH", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  const path = `/api/choirs/${choirId}`;
  expect((await patch(`${path}/display-name`, member.cookie, { displayName: " 新名字 ", expectedRevision: before.membershipRevision })).status).toBe(200);
  expect((await settings(choirId, member.cookie)).displayName).toBe("新名字");
  expect((await settings(otherId, member.cookie)).displayName).toBe("成员乙");
  expect((await settings(choirId, admin.cookie)).displayName).toBe("管理员甲");
  expect((await patch(`${path}/display-name`, member.cookie, { displayName: "过期写入", expectedRevision: before.membershipRevision })).status).toBe(409);
  expect((await patch(`${path}/name`, member.cookie, { name: "越权", expectedRevision: before.nameRevision })).status).toBe(403);
  const results = await Promise.all(["新云盘", "另一名称"].map(name => patch(`${path}/name`, admin.cookie, { name, expectedRevision: before.nameRevision })));
  expect(results.map(result => result.status).sort()).toEqual([200, 409]);
  const after = await settings(choirId, admin.cookie);
  expect(after.nameRevision).toBe(before.nameRevision + 1);
  expect(["新云盘", "另一名称"]).toContain(after.name);
  expect((await patch(`${path}/name`, admin.cookie, { name: "  ", expectedRevision: after.nameRevision })).status).toBe(400);
});

it("allows only one concurrent ownership transfer and protects the new owner", async () => {
  const a = await person("handoff-a@example.test"); const b = await person("handoff-b@example.test");
  const c = await person("handoff-c@example.test");
  const choirId = await drive(a, b);
  await env.DB.prepare("INSERT INTO memberships (id, choir_id, user_id, display_name) VALUES (?, ?, ?, '丙')").bind(crypto.randomUUID(), choirId, c.id).run();
  const bMember = (await state(b.cookie)).memberships[0]; const cMember = (await state(c.cookie)).memberships[0];
  const responses = await Promise.all([bMember, cMember].map(member => post(`/api/choirs/${choirId}/ownership`, a.cookie, { membershipId: member.id, confirm: true })));
  expect(responses.filter(response => response.status === 204)).toHaveLength(1);
  const current = [...(await state(a.cookie)).memberships, ...(await state(b.cookie)).memberships, ...(await state(c.cookie)).memberships];
  expect(current.filter(member => member.isOwner === 1 && member.status === "active")).toHaveLength(1);
});

it("delegates only a bounded grant scope, protects trustees and keeps issued grants after revocation", async () => {
  const owner = await person("permissions-owner@example.test");
  const trustee = await person("permissions-trustee@example.test");
  const target = await person("permissions-target@example.test");
  const choirId = await drive(owner, trustee);
  await env.DB.prepare("INSERT INTO memberships (id, choir_id, user_id, display_name) VALUES (?, ?, ?, '目标')").bind(crypto.randomUUID(), choirId, target.id).run();
  const trusteeId = (await state(trustee.cookie)).memberships[0].id;
  const targetId = (await state(target.cookie)).memberships[0].id;
  const empty = { operations: [], sharedLayers: [] };
  const update = (cookie: string, id: string, expectedRevision: number, operations: object, management: object = empty) => callWorker(`/api/choirs/${choirId}/memberships/${id}/permissions`, {
    method: "PUT", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ expectedRevision, operations, management }),
  });
  const invalidLayer = await update(owner.cookie, targetId, 0, { operations: [], sharedLayers: ["missing"] });
  expect(invalidLayer.status).toBe(400);
  expect(await invalidLayer.json()).toEqual({ error: "invalid_layer" });
  expect((await update(owner.cookie, trusteeId, 0, empty, { operations: ["manageInvites"], sharedLayers: ["S"] })).status).toBe(204);
  expect((await callWorker(`/api/choirs/${choirId}/join-code`, { headers: { cookie: trustee.cookie } })).status).toBe(403);
  expect((await update(trustee.cookie, trusteeId, 1, { operations: ["manageInvites"], sharedLayers: [] })).status).toBe(403);
  expect((await update(trustee.cookie, targetId, 0, { operations: ["modifyFiles"], sharedLayers: [] })).status).toBe(403);
  expect((await update(trustee.cookie, targetId, 0, { operations: [], sharedLayers: "all" })).status).toBe(403);
  expect((await update(trustee.cookie, targetId, 0, empty, { operations: ["manageInvites"], sharedLayers: [] })).status).toBe(403);
  expect((await update(trustee.cookie, targetId, 0, { operations: ["manageInvites"], sharedLayers: ["S"] })).status).toBe(204);
  expect((await update(owner.cookie, trusteeId, 1, empty)).status).toBe(204);
  expect((await callWorker(`/api/choirs/${choirId}/join-code`, { headers: { cookie: target.cookie } })).status).toBe(200);
  expect((await update(trustee.cookie, targetId, 1, empty)).status).toBe(403);
  const audit = await callWorker(`/api/choirs/${choirId}/permission-changes`, { headers: { cookie: owner.cookie } });
  const history = await audit.json() as { changes: unknown[] };
  expect(history.changes).toHaveLength(3);
  expect((await post(`/api/choirs/${choirId}/memberships/${targetId}`, owner.cookie, { action: "remove", expectedRevision: 1 })).status).toBe(204);
  expect((await post(`/api/choirs/${choirId}/memberships/${targetId}`, owner.cookie, { action: "restore", expectedRevision: 2 })).status).toBe(204);
  expect((await callWorker(`/api/choirs/${choirId}/join-code`, { headers: { cookie: target.cookie } })).status).toBe(403);
});

it("mirrors legacy edits during deployment and fences the old writer after a split", async () => {
  const owner = await person("transition-owner@example.test"), member = await person("transition-member@example.test");
  const choirId = await drive(owner, member), id = (await state(member.cookie)).memberships[0].id;
  const path = `/api/choirs/${choirId}/memberships`;
  const set = (enabled: boolean) => ({ operations: enabled ? ["editDriveInfo"] : [], sharedLayers: [] });
  // The deployed Worker only updates these legacy columns and the membership revision.
  const legacy = (use: boolean, grant: boolean) => env.DB.prepare(`UPDATE memberships SET permissions = ?,
    management_scope = ?, spend_credits = 0, grant_credits = 0, lifecycle_revision = lifecycle_revision + 1 WHERE id = ?`)
    .bind(JSON.stringify(set(use)), JSON.stringify(set(grant)), id).run();
  const read = async () => (await callWorker(path + "?rehearsal=1", { headers: { cookie: member.cookie } })).json();
  await legacy(true, false);
  expect(await read()).toMatchObject({ capabilities: { operations: { operations: ["editDriveInfo", "manageExercises"] } } });
  await legacy(false, true);
  expect(await read()).toMatchObject({ capabilities: { operations: set(false), management: { operations: ["editDriveInfo", "manageExercises"] } } });
  const split = await callWorker(`${path}/${id}/permissions?rehearsal=1`, { method: "PUT", headers: { cookie: owner.cookie, "content-type": "application/json" },
    body: JSON.stringify({ expectedRevision: 2, operations: { ...set(true), sharedLayers: ["S"] }, management: set(false) }) });
  expect(split.status).toBe(204);
  await expect(legacy(true, true)).rejects.toThrow("permission_writer_outdated");
  await env.DB.prepare("DELETE FROM choir_shared_layer_settings WHERE choir_id = ? AND slot = 'S'").bind(choirId).run();
  expect(await read()).toMatchObject({ capabilities: { operations: set(true) } });
  expect(await env.DB.prepare("SELECT renameDrive, editDriveInfo, manage_exercises, grant_exercises FROM membership_capabilities WHERE id = ?")
    .bind(id).first()).toEqual({ renameDrive: 1, editDriveInfo: 0, manage_exercises: 0, grant_exercises: 0 });
});

it("keeps rehearsal delegation bounded and preserves unseen grants on legacy saves", async () => {
  const owner = await person("owner-rehearsal@example.test");
  const trustee = await person("trustee-rehearsal@example.test");
  const target = await person("target-rehearsal@example.test");
  const choirId = await drive(owner, trustee);
  const trusteeId = (await state(trustee.cookie)).memberships[0].id;
  const targetId = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO memberships (id, choir_id, user_id, display_name) VALUES (?, ?, ?, '目标')").bind(targetId, choirId, target.id).run();
  const base = `/api/choirs/${choirId}/memberships`;
  const update = (cookie: string, id: string, expectedRevision: number, operations: string[], grants: string[] = [], query = "?rehearsal=1") =>
    callWorker(`${base}/${id}/permissions${query}`, { method: "PUT", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision, operations: { operations, sharedLayers: [] }, management: { operations: grants, sharedLayers: [] } }) });
  expect((await update(owner.cookie, trusteeId, 0, [], ["arrangeSetlists"])).status).toBe(204);
  expect((await update(trustee.cookie, targetId, 0, ["manageExercises"])).status).toBe(403);
  expect((await update(trustee.cookie, targetId, 0, ["arrangeSetlists"])).status).toBe(204);
  expect((await update(owner.cookie, targetId, 1, ["editDriveInfo"], [], "")).status).toBe(409);
  expect((await update(owner.cookie, targetId, 1, ["spendCredits"], [], "?credits=1")).status).toBe(204);
  const read = async (query: string) => (await callWorker(base + query, { headers: { cookie: target.cookie } })).json();
  expect(await read("?credits=1")).toMatchObject({ capabilities: { operations: { operations: ["spendCredits"] } } });
  expect(await read("?rehearsal=1")).toMatchObject({ capabilities: { operations: { operations: ["arrangeSetlists"] } } });
  const events = "?rehearsal=1&events=1";
  expect((await update(owner.cookie, trusteeId, 1, [], ["manageEvents"], events)).status).toBe(204);
  expect((await update(trustee.cookie, targetId, 2, ["arrangeSetlists", "manageAttendance"], [], events)).status).toBe(403);
  expect((await update(trustee.cookie, targetId, 2, ["arrangeSetlists", "manageEvents"], [], events)).status).toBe(204);
  expect((await update(owner.cookie, targetId, 3, [])).status).toBe(204);
  expect(await read("?rehearsal=1")).toMatchObject({ capabilities: { operations: { operations: [] } } });
  expect(await read(events)).toMatchObject({ capabilities: { operations: { operations: ["manageEvents"] } } });

  const announcements = "?announcements=1";
  expect(await read(announcements)).toMatchObject({ capabilities: { operations: { operations: [] } } });
  expect((await update(trustee.cookie, targetId, 4, ["manageAnnouncements"], [], announcements)).status).toBe(403);
  expect((await update(owner.cookie, trusteeId, 2, [], ["manageAnnouncements"], announcements)).status).toBe(204);
  expect((await update(trustee.cookie, targetId, 4, ["manageAnnouncements"], [], announcements)).status).toBe(204);
  expect((await update(owner.cookie, targetId, 5, ["manageEvents"], [], events)).status).toBe(204);
  expect(await read(events)).toMatchObject({ capabilities: { operations: { operations: ["manageEvents"] } } });
  expect(await read(announcements)).toMatchObject({ capabilities: { operations: { operations: ["manageAnnouncements"] } } });
  expect((await update(owner.cookie, targetId, 6, ["manageAnnouncements"], [], events)).status).toBe(400);
});

it("rejects future revisions before authorizing a permission update", async () => {
  const owner = await person("future-owner@example.test"); const target = await person("future-target@example.test");
  const choirId = await drive(owner, target); const member = (await state(target.cookie)).memberships[0];
  const response = await callWorker(`/api/choirs/${choirId}/memberships/${member.id}/permissions`, { method: "PUT", headers: { cookie: owner.cookie, "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: member.revision + 1, operations: { operations: ["uploadFiles"], sharedLayers: [] }, management: { operations: [], sharedLayers: [] } }) });
  expect(response.status).toBe(409);
});

it("rejects an owner's permission write when ownership changes before the write", async () => {
  const owner = await person("race-owner@example.test"); const successor = await person("race-successor@example.test");
  const choirId = await drive(owner, successor);
  const own = (await state(owner.cookie)).memberships[0]; const target = (await state(successor.cookie)).memberships[0];
  let transferred = false;
  const DB = new Proxy(env.DB, { get(db, key) {
    if (key === "batch") return async (statements: D1PreparedStatement[]) => {
      expect((await post(`/api/choirs/${choirId}/ownership`, owner.cookie, { membershipId: target.id, confirm: true })).status).toBe(204);
      transferred = true;
      return db.batch(statements);
    };
    const value = Reflect.get(db, key); return typeof value === "function" ? value.bind(db) : value;
  }});
  const execution = createExecutionContext();
  const response = await worker.fetch(new Request(`https://same-page.test/api/choirs/${choirId}/memberships/${own.id}/permissions`, { method: "PUT", headers: { cookie: owner.cookie, "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: own.revision, operations: { operations: ["manageInvites"], sharedLayers: [] }, management: { operations: ["manageInvites"], sharedLayers: [] } }) }), { ...env, DB }, execution);
  await waitOnExecutionContext(execution);
  expect(transferred).toBe(true); expect(response.status).toBe(409);
  expect((await callWorker(`/api/choirs/${choirId}/join-code`, { headers: { cookie: owner.cookie } })).status).toBe(403);
  const audit = await callWorker(`/api/choirs/${choirId}/permission-changes`, { headers: { cookie: successor.cookie } });
  const { changes } = await audit.json<{ changes: { after: string }[] }>();
  expect(changes.map(change => JSON.parse(change.after))).toEqual([{ ownerMembershipId: target.id }]);
});

it("lets active members read minimal permission facts and management configuration without acquiring write authority", async () => {
  const owner = await person("overview-owner@example.test"), member = await person("overview-member@example.test"), outsider = await person("overview-outsider@example.test");
  const choirId = await drive(owner, member);
  const get = (path: string, cookie = member.cookie) => callWorker(`/api/choirs/${choirId}/${path}`, { headers: { cookie } });
  expect((await state(member.cookie)).memberships[0].isPreviewEntry).toBe(0);
  const listing = await get("memberships");
  expect(listing.status).toBe(200);
  const data = await listing.json() as { memberships: Array<{ id: string; displayName: string; isOwner: number }> };
  expect(data.memberships).toHaveLength(2);
  expect(data.memberships.some(row => row.isOwner === 1)).toBe(true);
  expect(JSON.stringify(data)).not.toMatch(/email|userId|permissions"|example.test/);
  expect((await get("permission-layers")).status).toBe(200);
  const overview = await get("management");
  expect(overview.status).toBe(200);
  const configuration = await overview.json();
  expect(configuration).toMatchObject({ name: expect.any(String), guestAdmissionMode: expect.any(String), layers: expect.any(Array) });
  expect(Object.keys(configuration as object).sort()).toEqual(["capabilities", "guestAdmissionMode", "isMember", "layers", "name"]);
  for (const path of ["management", "memberships", "permission-layers"]) expect((await get(path, outsider.cookie)).status).toBe(403);
  expect((await get("permission-changes")).status).toBe(403);
  expect((await get("join-code")).status).toBe(403);
  expect(data.memberships.every(row => !Object.hasOwn(row, "userDeleted"))).toBe(true);
  await env.DB.prepare("UPDATE choirs SET guest_admission_mode = 'open', join_code_hash = NULL, is_preview_entry = 1 WHERE id = ?").bind(choirId).run();
  expect((await state(member.cookie)).memberships[0].isPreviewEntry).toBe(1);
  const guest = await post("/api/guest/session", "", { admission: "open", choirId });
  expect(guest.status).toBe(200);
  // Readers can discover safe configuration without acquiring membership data or operations.
  for (const cookie of [outsider.cookie, cookieFrom(guest)]) {
    const response = await get("management", cookie);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ isMember: false, capabilities: { isOwner: false, operations: { operations: [], sharedLayers: [] }, management: { operations: [], sharedLayers: [] } } });
    for (const path of ["memberships", "permission-layers", "join-code", "permission-changes", "scores/trash"]) expect((await get(path, cookie)).status).toBe(403);
    expect((await callWorker(`/api/choirs/${choirId}/name`, { method: "PATCH", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ name: "不能改名", expectedRevision: 0 }) })).status).toBe(403);
  }
  expect((await callWorker(`/api/choirs/${choirId}/management`)).status).toBe(403);
  const memberState = (await state(member.cookie)).memberships[0];
  const permissions = { operations: ["uploadFiles"], sharedLayers: [] };
  expect((await callWorker(`/api/choirs/${choirId}/memberships/${memberState.id}/permissions`, { method: "PUT", headers: { cookie: member.cookie, "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: memberState.revision, operations: permissions, management: { operations: [], sharedLayers: [] } }) })).status).toBe(403);
  await post(`/api/choirs/${choirId}/memberships/${memberState.id}`, owner.cookie, { action: "remove", expectedRevision: memberState.revision });
  expect(await (await get("management")).json()).toMatchObject({ isMember: false });
  for (const path of ["memberships", "permission-layers"]) expect((await get(path)).status).toBe(403);
});

it("filters removed members by the current operation grant and preserves the opt-in credit permissions", async () => {
  const owner = await person("directory-owner@example.test");
  const manager = await person("directory-manager@example.test");
  const removed = await person("directory-removed@example.test");
  const choirId = await drive(owner, manager);
  const managerId = (await state(manager.cookie)).memberships[0].id;
  const removedId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO memberships (id, choir_id, user_id, display_name) VALUES (?, ?, ?, '待移除成员')")
      .bind(removedId, choirId, removed.id),
    env.DB.prepare("UPDATE memberships SET permissions = ?, spend_credits = 1 WHERE id = ?")
      .bind(JSON.stringify({ operations: ["removeMembers"], sharedLayers: [] }), managerId),
  ]);
  const path = `/api/choirs/${choirId}/memberships`;
  expect((await post(`${path}/${removedId}`, owner.cookie, { action: "remove", expectedRevision: 0 })).status).toBe(204);
  const read = async (cookie: string, query = "") => {
    const response = await callWorker(path + query, { headers: { cookie } });
    expect(response.status).toBe(200);
    return response.json<{ actorId: string; capabilities: { operations: { operations: string[] } };
      memberships: Array<{ id: string; removedAt?: number; recoverable?: number }> }>();
  };
  const legacy = await read(manager.cookie);
  expect(legacy.actorId).toBe(managerId);
  expect(legacy.capabilities.operations.operations).toEqual(["removeMembers"]);
  expect(legacy.memberships.find(row => row.id === removedId)).toMatchObject({ recoverable: 1 });
  expect((await read(manager.cookie, "?credits=1")).capabilities.operations.operations).toEqual(["removeMembers", "spendCredits"]);

  await env.DB.prepare("UPDATE memberships SET permissions = ? WHERE id = ?")
    .bind(JSON.stringify({ operations: [], sharedLayers: [] }), managerId).run();
  const restricted = await read(manager.cookie);
  expect(restricted.memberships.some(row => row.id === removedId)).toBe(false);
  expect(restricted.memberships.every(row => !Object.hasOwn(row, "removedAt"))).toBe(true);
  expect((await read(owner.cookie)).memberships.find(row => row.id === removedId)).toMatchObject({ recoverable: 1 });
});

it("preserves the start roster, reply and idempotent marks across removal and cleanup", async () => {
 const owner=await person("agenda@example.test"), member=await person("guest@example.test");
 const choirId=await drive(owner,member);
 const path=`/api/choirs/${choirId}/events`;
 const send=(user:typeof owner,data?:unknown)=>callWorker(path,{method:data?"POST":"GET",headers:{cookie:user.cookie,"X-Same-Page-Owner-User-Id":user.id,"content-type":"application/json"},body:data?JSON.stringify(data):undefined});
 const read=async(user=owner)=> (await send(user)).json<import("../src/shared/events").Schedule>();
 const recent=(user:typeof owner)=>callWorker(path+"?recent=1",{headers:{cookie:user.cookie,"X-Same-Page-Owner-User-Id":user.id}});
 expect(await (await recent(owner)).json()).toEqual({event:null,refreshAt:null});
 const target=(await state(member.cookie)).memberships[0].id;
 const series=crypto.randomUUID(),starts=Date.now()+100000;
 const details={title:"Meeting",category:"",place:"",note:"",zone:"UTC",invite:null,resources:[],attendance:true,rsvp:true};
 const create={action:"create",series,details,slots:[{starts,ends:starts+60000},{starts:starts+604800000,ends:starts+604860000}]};
 expect((await send(member,create)).status).toBe(409);
 expect((await send(owner,create)).status).toBe(204);
 // Lost confirmation: same form and every occurrence must match, with current rights.
 expect((await send(owner,create)).status).toBe(204);
 expect((await send(member,create)).status).toBe(409);
 expect((await send(owner,{...create,slots:create.slots.slice(0,1)})).status).toBe(409);
 expect((await send(owner,{...create,details:{...details,title:"Another"}})).status).toBe(409);
 const event={id:series+"-0",revision:0};
 const later={id:series+"-1",revision:0};
 const batch={...event,action:"edit",slot:create.slots[0],future:true,following:[later],
   details:{...details,title:"Renamed",zone:"America/Los_Angeles"}};
 // Moving the anchor into yesterday would leave only the second slot in the future.
 const beforeMove=(await read()).events;
 const yesterday=starts-86400000;
 expect((await send(owner,{...batch,slot:{starts:yesterday,ends:yesterday+60000}})).status).toBe(409);
 expect((await read()).events).toEqual(beforeMove);
 await env.DB.prepare("UPDATE drive_events SET details=json_set(details,'$.zone','Asia/Shanghai') WHERE id=?")
   .bind(later.id).run();
 const exception={...later,action:"edit",slot:{...create.slots[1],ends:starts+604920000},future:false,
   details:{...details,category:"Board",place:"Room B",invite:[target]}};
 expect((await send(owner,exception)).status).toBe(204);
 expect((await send(owner,batch)).status).toBe(409);
 expect((await send(owner,{...batch,following:[]})).status).toBe(409);
 expect((await send(owner,{...batch,details:{...details,place:"Room C"}})).status).toBe(409);
 expect((await send(owner,{...event,action:"cancel",future:true,following:[later]})).status).toBe(409);
 expect((await read()).events).toMatchObject([
   {revision:0,title:"Meeting",cancelled:0}, {revision:1,place:"Room B",cancelled:0},
 ]);
 expect((await send(owner,{...batch,following:[{...later,revision:1}]})).status).toBe(204);
 expect((await read()).events).toMatchObject([
   {...create.slots[0],category:"",zone:"UTC",title:"Renamed",invite:null},
   {...exception.slot,category:"Board",zone:"Asia/Shanghai",title:"Renamed",place:"Room B",invite:[target]},
 ]);
 expect((await send(owner,{...exception,revision:2,details:{...exception.details,invite:null}})).status).toBe(204);
 event.revision++;
 expect((await read(member)).events[0].people).toHaveLength(1);
 expect((await send(member,{...event,action:"reply",reply:"yes"})).status).toBe(204);
 expect((await read()).events[0].people.find(p=>p.member===target)).toMatchObject({reply:"yes",mark:null});
 expect(await (await recent(member)).json()).toEqual({
   event:{id:event.id,actor:target,revision:1,...create.slots[0],title:"Renamed",place:"",reply:"yes"},refreshAt:starts,
 });
 expect(await (await recent(owner)).json()).toMatchObject({event:{id:event.id,reply:"waiting"}});
 await env.DB.prepare("UPDATE drive_events SET starts=? WHERE id=?").bind(Date.now(),event.id).run();
 await env.DB.prepare("UPDATE memberships SET status='removed' WHERE id=?").bind(target).run();
 expect((await send(member)).status).toBe(403);
 expect((await recent(member)).status).toBe(403);
 await env.DB.prepare("DELETE FROM memberships WHERE id=?").bind(target).run();
 await env.DB.prepare("INSERT INTO memberships(id,choir_id,user_id,display_name) VALUES('later',?,?,'Later')").bind(choirId,member.id).run();
 const mark={...event,action:"mark",actor:(await read()).actor,member:target,op:crypto.randomUUID(),mark:"late",version:0};
 expect((await send(owner,mark)).status).toBe(204);
 expect((await send(owner,mark)).status).toBe(204);
 expect((await send(owner,{...mark,op:crypto.randomUUID(),mark:"absent"})).status).toBe(409);
 expect((await send(owner,{...event,action:"complete"})).status).toBe(204);
 const events=(await read()).events;
 expect(events[0].people.find(p=>p.member===target)).toMatchObject({reply:"yes",mark:"late",version:1});
 expect(events[0].people.some(p=>p.member==="later")).toBe(false);
 expect(events[1].people.some(p=>p.member==="later")).toBe(true);
 expect((await read(member)).events).toHaveLength(1);
 expect(await (await recent(member)).json()).toMatchObject({event:{id:later.id}});
});

it("isolates member announcements and fences publication retries, concurrent edits and removal", async () => {
  const owner = await person("notice-owner@example.test"), member = await person("notice-member@example.test");
  const choir = await drive(owner, member);
  const send = (user: typeof owner, data?: unknown, path = choir, expected = user.id) =>
    callWorker(`/api/choirs/${path}/announcements`, {
      method: data ? "POST" : "GET",
      headers: { cookie: user.cookie, "X-Same-Page-Owner-User-Id": expected, "content-type": "application/json" },
      body: data ? JSON.stringify(data) : undefined,
    });
  const publish = { action: "publish", id: crypto.randomUUID(), title: "Entry", body: "East" };
  expect((await send(member, publish)).ok).toBe(false);
  expect((await send(owner, publish, choir, member.id)).status).toBe(401);
  expect((await send(owner, publish, crypto.randomUUID())).status).toBe(403);
  expect((await send(owner, publish)).ok).toBe(true);
  expect((await send(owner, publish)).ok).toBe(true);
  expect(await (await send(member)).json()).toMatchObject({ manage: false, items: [{ body: "East", revision: 1 }] });
  const edit = { ...publish, action: "edit", revision: 1, body: "West" };
  expect((await send(owner, edit)).ok).toBe(true);
  expect((await send(owner, { ...edit, body: "North" })).status).toBe(409);
  await env.DB.prepare("UPDATE memberships SET status='removed',removed_at=? WHERE choir_id=? AND user_id=?")
    .bind(Date.now(), choir, member.id).run();
  expect((await send(member)).status).toBe(403);
  expect((await send(owner, { action: "delete", id: publish.id, revision: 2 })).ok).toBe(true);
  expect((await send(owner, publish)).status).toBe(409);
  expect(await (await send(owner)).json()).toMatchObject({ items: [], version: 3 });
});
