import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { preparePublicIntro, publishPublicIntro } from "./publish-public-intro.mjs";
import { publicIntroKey, publicIntroMediaKey, publicIntroPointerKey, publicIntroSnapshotKey } from "../src/shared/public-intro-paths.ts";

function bucketFixture() {
  const objects = new Map();
  return {
    objects,
    async put(key, body, { onlyIf = {}, customMetadata } = {}) {
      const existing = objects.get(key);
      if (onlyIf.etagDoesNotMatch === "*" && existing || onlyIf.etagMatches && existing?.etag !== onlyIf.etagMatches) return null;
      const bytes = Buffer.from(body);
      const object = { etag: createHash("sha256").update(bytes).digest("hex"), customMetadata, arrayBuffer: async () => bytes };
      objects.set(key, object);
      return object;
    },
    async get(key) { return objects.get(key) ?? null; },
  };
}

const a = preparePublicIntro("a".repeat(40), { fixture: true });
const b = { ...a, source: "b".repeat(40) };
const ancestor = (older, newer) => older <= newer;
const publish = (bucket, candidate) => publishPublicIntro(bucket, candidate, { ancestor });
const read = async (bucket, key) => JSON.parse(Buffer.from(await (await bucket.get(key)).arrayBuffer()));

test("publish verifies all objects before moving the pointer, keeps history, and rejects stale runs", async () => {
  const bucket = bucketFixture();
  const first = await publish(bucket, a);
  assert.equal(first.revision, 1);
  assert.equal(first.previous, null);
  const firstSnapshot = publicIntroSnapshotKey + first.snapshot + ".json";
  assert.equal((await read(bucket, firstSnapshot)).source, a.source);

  const put = bucket.put.bind(bucket);
  bucket.put = async (key, body, options) => {
    if (key.startsWith(publicIntroMediaKey)) throw new Error("injected upload failure");
    return put(key, body, options);
  };
  await assert.rejects(publish(bucket, b), /injected upload failure/);
  assert.equal((await read(bucket, publicIntroPointerKey)).snapshot, first.snapshot);

  bucket.put = put;
  const second = await publish(bucket, b);
  assert.equal(second.previous, first.snapshot);
  assert.equal(second.revision, 2);
  assert.equal((await read(bucket, firstSnapshot)).revision, 1);
  assert.equal((await publish(bucket, a)).status, "already-published");
  assert.equal((await publish(bucket, b)).status, "already-published");
  assert.equal((await read(bucket, publicIntroPointerKey)).snapshot, second.snapshot);
});

test("preserve the legacy revision and lose a concurrent pointer update safely", async () => {
  const bucket = bucketFixture();
  await bucket.put(publicIntroKey, JSON.stringify({ version: 1, source: a.source, locales: a.locales, revision: 8 }));
  const first = await publish(bucket, a);
  assert.equal(first.revision, 9);
  const put = bucket.put.bind(bucket);
  bucket.put = async (key, body, options) => {
    if (key === publicIntroPointerKey) {
      await put(key, JSON.stringify({ revision: 10, source: "c".repeat(40), snapshot: "c".repeat(64), previous: first.snapshot }));
    }
    return put(key, body, options);
  };
  await assert.rejects(publish(bucket, b), /Concurrent public introduction publication/);
  assert.equal((await read(bucket, publicIntroPointerKey)).source, "c".repeat(40));
});
