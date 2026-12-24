import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { contentType, immutablePut, openFrontendReleaseBucket } from "./frontend-release.mjs";
import { ancestor, checkWebsiteRoutes } from "./website-candidate.mjs";

// The HTML points at hashed chunks, including lazy locale imports. Compare
// the actual built entry, not just the last push's changed files.
export async function publishWebsite(bucket, root = "dist/client/site", initial = false,
  { sha, cwd, preflight = checkWebsiteRoutes } = {}) {
  const prefix = "public-intro/site/";
  const key = prefix + "index.html";
  const previous = await bucket.get(key);
  if (initial && previous) return "already initialized";
  if (sha) {
    assert.match(sha, /^[a-f0-9]{40}$/);
    const prior = previous?.customMetadata?.source;
    if (prior && !ancestor(prior, sha, cwd)) return "superseded";
  }
  const html = await readFile(root + "/index.html");
  assert.match(html.toString(), /src="\/site\/assets\/[^"]+\.js"/);
  assert.doesNotMatch(html.toString(), /same-page-build-id|manifest\.webmanifest/);
  const pages = html.toString().match(/<meta name="website-pages" content="([a-f0-9]{64})">/)?.[1];
  if (previous && pages === previous.customMetadata?.pages && html.equals(Buffer.from(await previous.arrayBuffer()))) return "unchanged";
  let get;
  if (sha && !initial) {
    const check = await preflight(sha);
    if (check?.deferred) return `deferred (${check.deferred}). Retry on next successful main CI or daily schedule.`;
    assert.equal(typeof check, "function", "Invalid website preflight");
    get = check;
  }
  for (const name of await readdir(root + "/assets")) {
    assert.match(name, /^[\w.-]+$/);
    const file = "assets/" + name;
    await immutablePut(bucket, prefix + file, await readFile(root + "/" + file), {
      contentType: name.endsWith(".svg") ? "image/svg+xml" : contentType(name),
    });
  }
  // Stage immutable documents before switching the entry and its pointer together.
  if (pages) {
    const files = await readdir(root + "/pages");
    assert.ok(files.length);
    const hash = createHash("sha256");
    for (const file of files.sort()) {
      assert.match(file, /^[\w-]+\.txt$/);
      const bytes = await readFile(root + "/pages/" + file);
      hash.update("pages/" + file).update(bytes);
      await immutablePut(bucket, prefix + "pages/" + pages + "/" + file, bytes, { contentType: contentType("index.html") });
    }
    assert.equal(hash.digest("hex"), pages, "Incomplete website pages");
  }
  // Test the public Worker before committing HTML, including the historical
  // R2 octet-stream failure that returned HTTP 200 but a blank page.
  if (get) {
    for (const [, file] of html.toString().matchAll(/(?:src|href)="\/site\/(assets\/[\w.-]+\.(?:js|css))"/g)) {
      const response = await get("/site/" + file);
      assert.equal(response.headers.get("content-type")?.split(";")[0], contentType(file), file);
      assert.ok((await readFile(root + "/" + file)).equals(Buffer.from(await response.arrayBuffer())), file);
    }
  }
  assert.ok(await bucket.put(key, html, {
    onlyIf: previous ? { etagMatches: previous.etag } : { etagDoesNotMatch: "*" },
    customMetadata: { contentType: contentType(key), ...(pages && { pages }), ...(sha && { source: sha }) },
  }), "Website changed during publication");
  assert.deepEqual(Buffer.from(await (await bucket.get(key)).arrayBuffer()), html);
  return "published";
}

if (import.meta.main) {
  const initial = process.argv[2] === "--initial";
  const sha = initial ? process.env.GITHUB_SHA : process.env.WEBSITE_SOURCE;
  assert.match(sha, /^[a-f0-9]{40}$/);
  const bucket = await openFrontendReleaseBucket({
    account: process.env.CLOUDFLARE_ACCOUNT_ID, token: process.env.CLOUDFLARE_API_TOKEN,
  });
  try {
    const root = initial ? "dist/client/site" : "verified/dist/client/site";
    console.log(`Website ${sha}: ${await publishWebsite(bucket, root, initial, { sha })}`);
  } finally { bucket.close(); }
}
