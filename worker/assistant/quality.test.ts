import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { hashPassword } from "better-auth/crypto";
import { expect, test } from "vitest";
import worker from "../index";
import { TEST_PASSWORD, signInWithPassword, cookieFrom } from "../test/auth";

test("quality reports require current account consent and delete independently of chat history", async () => {
  const bucket = env.SCORES_BUCKET;
  const id = crypto.randomUUID(),
    email = id + "@quality.test",
    now = Date.now();
  const callWorker = async (path: string, init: RequestInit = {}) => {
    const ctx = createExecutionContext();
    const headers = new Headers(init.headers);
    headers.set("Origin", "https://same-page.test");
    const response = await worker.fetch(
      new Request("https://same-page.test" + path, { ...init, headers }),
      { ...env, ASSISTANT_QUALITY: bucket, ASSISTANT_QUALITY_USER: id },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return response;
  };
  expect((await callWorker("/api/assistant-quality")).status).toBe(401);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES (?,?,?,1,?,?)",
    ).bind(id, "tester", email, now, now),
    env.DB.prepare(
      "INSERT INTO account(id,account_id,provider_id,user_id,password,created_at,updated_at) VALUES (?,?,'credential',?,?,?,?)",
    ).bind(crypto.randomUUID(), id, id, await hashPassword(TEST_PASSWORD), now, now),
  ]);
  const cookie = cookieFrom(await signInWithPassword({ email, callWorker }));
  const send = (command: object, user: string = id) =>
    callWorker("/api/assistant-quality", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify({ user, command }),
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
  const upload = { action: "record", generation: crypto.randomUUID(), record };
  expect((await send(upload)).status).toBe(403);
  expect((await send({ action: "enable" }, "other")).status).toBe(403);
  upload.generation = (await (await send({ action: "enable" })).json<{ generation: string }>()).generation;
  expect((await send({ ...upload, record: { ...record, xml: "private" } })).status).toBe(400);
  expect((await send(upload)).status).toBe(200);
  const rows = await bucket.list({ prefix: "turns/" });
  expect(rows.objects).toHaveLength(1);
  const stored = await (await bucket.get(rows.objects[0].key))!.text();
  expect(stored).not.toMatch(/synthetic-token|private source|tester/);
  expect(stored).not.toContain(id);
  expect(JSON.parse(stored).turn).toBe(record.turn);
  // A nonempty catalog alone is not evidence that sensitive content reached the model.
  for (const materialReads of [0, 1]) {
    const attempt = crypto.randomUUID();
    const next = { ...record, attempt, answer: "第八小节渐弱", materialReads };
    expect((await send({ ...upload, record: next })).status).toBe(200);
    const key = rows.objects[0].key.replace(record.attempt, attempt);
    const saved = await (await bucket.get(key))!.json<{ answer?: string }>();
    expect(saved.answer).toBe(materialReads ? undefined : next.answer);
  }
  await send({ action: "disable" });
  await send({ action: "enable" });
  expect((await send(upload)).status).toBe(403);
  expect((await send({ action: "delete" }, "other")).status).toBe(403);
  expect(await bucket.head(rows.objects[0].key)).toBeTruthy();
  expect((await send({ action: "delete" })).status).toBe(200);
  expect(await bucket.head(rows.objects[0].key)).toBeNull();
});
