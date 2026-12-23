import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { hashPassword } from "better-auth/crypto";
import { expect, test } from "vitest";
import worker from "../index";
import { TEST_PASSWORD, signInWithPassword, cookieFrom } from "../test/auth";

test("quality reports require the designated session and stop on configuration withdrawal", async () => {
  const bucket = env.ASSISTANT_QUALITY!;
  const id = crypto.randomUUID(),
    email = id + "@quality.test",
    now = Date.now();
  let approved: string | undefined;
  const callWorker = async (path: string, init: RequestInit = {}) => {
    const ctx = createExecutionContext();
    const headers = new Headers(init.headers);
    headers.set("Origin", "https://same-page.test");
    const response = await worker.fetch(
      new Request("https://same-page.test" + path, { ...init, headers }),
      {
        ...env,
        ASSISTANT_ENABLED: "1",
        ASSISTANT_DICTATION: "1",
        ASSISTANT_GEMMA: "1",
        AI: {
          run: () => {
            throw Error("unexpected model call");
          },
        } as unknown as Ai,
        ASSISTANT_QUALITY_USER: approved,
      },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return response;
  };
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES (?,?,?,1,?,?)",
    ).bind(id, "tester", email, now, now),
    env.DB.prepare(
      "INSERT INTO account(id,account_id,provider_id,user_id,password,created_at,updated_at) VALUES (?,?,'credential',?,?,?,?)",
    ).bind(crypto.randomUUID(), id, id, await hashPassword(TEST_PASSWORD), now, now),
  ]);
  const cookie = cookieFrom(await signInWithPassword({ email, callWorker }));
  const send = (data: object, user: string = id) =>
    callWorker("/api/assistant-quality", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify({ user, record: data }),
    });
  const record = {
    chat: crypto.randomUUID(),
    turn: crypto.randomUUID(),
    attempt: crypto.randomUUID(),
    retry: false,
    build: "development",
    model: "gpt-6-luna",
    page: 1,
    history: 0,
    image: false,
    materials: 1,
    notation: true,
    question: "Bearer synthetic-token",
    answer: "private source",
    omitted: false,
    outcome: "ok",
    durationMs: 500,
    requests: [],
    components: [],
  };
  const session = async () =>
    (await callWorker("/api/auth/get-session", { headers: { cookie } })).json<{ assistantPreview?: boolean }>();
  expect((await session()).assistantPreview).toBeUndefined();
  expect((await send(record)).status).toBe(403);
  // A real member with a pre-preview client must not reach parsing, billing or inference.
  const choir = crypto.randomUUID(),
    member = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO choirs (id, owner_membership_id, name, guest_admission_mode, storage_used_bytes) VALUES (?, ?, 'test', 'open', 0)",
    ).bind(choir, member),
    env.DB.prepare(
      "INSERT INTO memberships (id, choir_id, user_id, display_name, status) VALUES (?, ?, ?, 'tester', 'active')",
    ).bind(member, choir, id),
  ]);
  const other = crypto.randomUUID();
  const grant = (user: string) => env.DB.prepare("INSERT INTO product_administrators(user_id) VALUES(?)").bind(user);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES (?, 'other', ?, 1, ?, ?)").bind(other, other + "@quality.test", now, now),
    grant(other),
  ]);
  for (const multiple of [false, true]) {
    if (multiple) await grant(id).run();
    expect((await session()).assistantPreview).toBeUndefined();
    for (const suffix of ["", "/dictate"]) {
      const result = await callWorker(
        "/api/choirs/" + choir + "/scores/" + crypto.randomUUID() + "/assistant" + suffix,
        {
          method: "POST",
          headers: { cookie, "X-Same-Page-Attachments": "2" },
          body: "{}",
        },
      );
      expect(result.status).toBe(403);
    }
  }
  expect((await bucket.list({ prefix: "turns/" })).objects).toHaveLength(0);
  await env.DB.prepare("DELETE FROM product_administrators WHERE user_id=?").bind(other).run();
  expect((await session()).assistantPreview).toBe(true);
  approved = crypto.randomUUID();
  expect((await send(record, approved)).status).toBe(403);
  approved = id;
  expect((await callWorker("/api/assistant-quality", { method: "POST" })).status).toBe(401);
  expect((await send(record, "other")).status).toBe(403);
  expect((await send({ ...record, xml: "private" })).status).toBe(400);
  expect((await send(record)).status).toBe(204);
  const rows = await bucket.list({ prefix: "turns/" });
  expect(rows.objects).toHaveLength(1);
  expect(await env.SCORES_BUCKET.head(rows.objects[0].key)).toBeNull();
  const stored = await (await bucket.get(rows.objects[0].key))!.text();
  expect(stored).not.toMatch(/synthetic-token|private source|tester/);
  expect(stored).not.toContain(id);
  expect(JSON.parse(stored).turn).toBe(record.turn);
  // A nonempty catalog alone is not evidence that sensitive content reached the model.
  for (const materialReads of [0, 1]) {
    const attempt = crypto.randomUUID();
    const next = { ...record, attempt, answer: "第八小节渐弱", materialReads };
    expect((await send(next)).status).toBe(204);
    const key = rows.objects[0].key.replace(record.attempt, attempt);
    const saved = await (await bucket.get(key))!.json<{ answer?: string }>();
    expect(saved.answer).toBe(materialReads ? undefined : next.answer);
  }
  approved = undefined;
  expect((await session()).assistantPreview).toBe(true);
  expect((await send(record)).status).toBe(403);
  approved = id;
  await env.DB.prepare("DELETE FROM product_administrators WHERE user_id=?").bind(id).run();
  expect((await session()).assistantPreview).toBeUndefined();
  expect((await send(record)).status).toBe(403);
  const prefix = rows.objects[0].key.split("/").slice(0, 2).join("/") + "/";
  const entries = await bucket.list({ prefix });
  expect(entries.objects).toHaveLength(3);
  await bucket.delete(entries.objects.map((o) => o.key));
  expect((await bucket.list({ prefix })).objects).toHaveLength(0);
});
