import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { qualityRecord } from "../../src/shared/assistant-quality";
import { readContextSession } from "../auth/context-session";
import type { AppEnvironment } from "../env";
import { encodeBase64Url } from "../security/crypto";

const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.enum(["enable", "disable", "delete"]) }),
  z.strictObject({ action: z.literal("record"), generation: z.uuid(), record: qualityRecord }),
]);
export const qualityRoutes = new Hono<AppEnvironment>();
qualityRoutes.on(["GET", "POST"], "/assistant-quality", bodyLimit({ maxSize: 64000 }), async (c) => {
  c.header("Cache-Control", "private, no-store");
  const bucket = c.env.ASSISTANT_QUALITY;
  if (!bucket || !c.env.ASSISTANT_QUALITY_USER) return c.body(null, 204);
  const session = await readContextSession(c);
  if (!session) return c.body(null, 401);
  const user = session.user.id;
  if (user !== c.env.ASSISTANT_QUALITY_USER) return c.body(null, c.req.method === "GET" ? 204 : 403);
  // Stable across invite-key rotations. The scope is a lookup hint, never a credential.
  const owner = encodeBase64Url(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode("assistant-quality:" + user)),
    ),
  );
  const key = "consent/" + owner;
  const prefix = "turns/" + owner + "/";
  const current = async () => (await bucket.head(key))?.customMetadata?.generation ?? null;
  if (c.req.method === "GET") return c.json({ user, scope: owner, generation: await current() });
  if (c.req.header("Content-Type")?.split(";")[0].trim() !== "application/json") return c.body(null, 415);
  const input = await c.req.json().catch(() => null);
  if (input?.user !== user) return c.body(null, 403);
  const parsed = command.safeParse(input.command);
  if (!parsed.success) return c.body(null, 400);
  const action = parsed.data;
  if (action.action === "enable") {
    const generation = crypto.randomUUID();
    await bucket.put(key, "", { customMetadata: { generation } });
    return c.json({ generation });
  }
  if (action.action === "record") {
    const { generation, record } = action;
    if ((await current()) !== generation) return c.body(null, 403);
    const object = prefix + generation + "/" + record.attempt + ".json";
    if (record.omitted || record.image || record.materials) {
      record.omitted = true;
      delete record.answer;
    }
    await bucket.put(object, JSON.stringify({ schema: 1, received: new Date().toISOString(), ...record }), {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "application/json" },
    });
    // Revocation can race an in-flight put, including after a delete listing.
    if ((await current()) !== generation) {
      await bucket.delete(object);
      return c.body(null, 403);
    }
    return c.json({ saved: true });
  }
  await bucket.delete(key);
  if (action.action === "delete") {
    for (;;) {
      const page = await bucket.list({ prefix, limit: 1000 });
      if (page.objects.length) await bucket.delete(page.objects.map((o) => o.key));
      if (!page.truncated) break;
    }
  }
  return c.json({ generation: null });
});
