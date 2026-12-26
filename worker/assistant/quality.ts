import { assistantPreview, qualityBucket } from "./preview";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { omitAnswer, qualityRecord } from "../../src/shared/assistant-quality";
import { readContextSession } from "../auth/context-session";
import type { AppEnvironment } from "../env";
import { readJsonObject } from "../json-object";
import { encodeBase64Url } from "../security/crypto";

export const qualityRoutes = new Hono<AppEnvironment>();
qualityRoutes.post("/assistant-quality", bodyLimit({ maxSize: 64000 }), async (c) => {
  c.header("Cache-Control", "private, no-store");
  if (!c.env.ASSISTANT_QUALITY || !c.env.ASSISTANT_QUALITY_USER) return c.body(null, 403);
  const session = await readContextSession(c);
  if (!session) return c.body(null, 401);
  const user = session.user.id;
  const bucket = qualityBucket(c.env, user);
  if (!bucket || !(await assistantPreview(c.env, user))) return c.body(null, 403);
  // Stable across invite-key rotations. The scope is a lookup hint, never a credential.
  const owner = encodeBase64Url(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode("assistant-quality:" + user)),
    ),
  );
  if (c.req.header("Content-Type")?.split(";")[0].trim() !== "application/json") return c.body(null, 415);
  const input = await readJsonObject(c.req);
  if (input?.user !== user) return c.body(null, 403);
  const parsed = qualityRecord.safeParse(input.record);
  if (!parsed.success) return c.body(null, 400);
  const record = parsed.data;
  const object = "turns/" + owner + "/" + record.attempt + ".json";
  if (omitAnswer(record)) {
    record.omitted = true;
    delete record.answer;
  }
  await bucket.put(
    object,
    JSON.stringify({
      schema: 1,
      received: new Date().toISOString(),
      ...record,
    }),
    {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "application/json" },
    },
  );
  return c.body(null, 204);
});
