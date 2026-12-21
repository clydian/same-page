import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { contentType, immutablePut, openFrontendReleaseBucket } from "./frontend-release.mjs";

// Only the small HTML entry is mutable. A failed upload leaves the current
// site usable, including lazy imports in already open pages.
export async function publishWebsite(bucket, root = "dist/client/site", initial = false) {
  const prefix = "public-intro/site/";
  const key = prefix + "index.html";
  const previous = await bucket.get(key);
  if (initial && previous) return;
  const html = await readFile(root + "/index.html");
  assert.match(html.toString(), /src="\/site\/assets\/[^"]+\.js"/);
  assert.doesNotMatch(html.toString(), /same-page-build-id|manifest\.webmanifest/);
  for (const name of await readdir(root + "/assets")) {
    assert.match(name, /^[\w.-]+$/);
    const file = "assets/" + name;
    await immutablePut(bucket, prefix + file, await readFile(root + "/" + file), {
      contentType: name.endsWith(".svg") ? "image/svg+xml" : contentType(name),
    });
  }
  assert.ok(await bucket.put(key, html, {
    onlyIf: previous ? { etagMatches: previous.etag } : { etagDoesNotMatch: "*" },
    customMetadata: { contentType: contentType(key) },
  }), "Website changed during publication");
  assert.deepEqual(Buffer.from(await (await bucket.get(key)).arrayBuffer()), html);
}

if (import.meta.main) {
  const bucket = await openFrontendReleaseBucket({
    account: process.env.CLOUDFLARE_ACCOUNT_ID, token: process.env.CLOUDFLARE_API_TOKEN,
  });
  try { await publishWebsite(bucket, "dist/client/site", process.argv[2] === "--initial"); } finally { bucket.close(); }
}
