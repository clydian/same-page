import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { supportedLocales } from "../src/i18n/locales.ts";
import { productIntro, publicIntroSchema } from "../src/shared/public-intro.ts";
import { publicIntroKey, publicIntroMediaKey, publicIntroMediaPrefix } from "../src/shared/public-intro-paths.ts";
import { immutablePut, openFrontendReleaseBucket, preflightReleaseBucket } from "./frontend-release.mjs";
import { forEachReleaseFile } from "./release-files.mjs";

export function preparePublicIntro(source, revision, cwd = process.cwd()) {
  assert.match(source, /^[a-f0-9]{40}$/);
  const read = file => execFileSync("git", ["show", `${source}:${file}`], { cwd, maxBuffer: 4_000_000 });
  const media = new Map();
  const urls = new Map();
  const asset = name => {
    if (urls.has(name)) return urls.get(name);
    const bytes = read("src/client/assets/home/" + name);
    assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
    assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
    const file = createHash("sha256").update(bytes).digest("hex") + ".webp";
    media.set(file, bytes);
    const url = publicIntroMediaPrefix + file;
    urls.set(name, url);
    return url;
  };
  // Previously published commits stored these messages in entry.json.
  const hasPublicCatalog = Boolean(execFileSync("git", ["ls-tree", "--name-only", source,
    "src/i18n/messages/zh-Hans/public-intro.json"], { cwd, encoding: "utf8" }).trim());
  const locales = Object.fromEntries(supportedLocales.map(locale => {
    const entry = JSON.parse(read(`src/i18n/messages/${locale}/entry.json`));
    const catalog = hasPublicCatalog ? JSON.parse(read(`src/i18n/messages/${locale}/public-intro.json`)) : entry;
    const valueAt = (messages, key) => key.split(".").reduce((message, part) => message?.[part], messages);
    const text = key => valueAt(catalog, key) ?? valueAt(entry, key);
    return [locale, productIntro(text, asset, locale)];
  }));
  return { snapshot: publicIntroSchema.parse({ version: 1, revision, source, locales }), media };
}

export async function publishPublicIntro(bucket, { snapshot, media }, expectedRevision) {
  const body = JSON.stringify(publicIntroSchema.parse(snapshot));
  assert.ok(Buffer.byteLength(body) <= 256_000);
  assert.equal(snapshot.revision, expectedRevision + 1);
  const current = await bucket.get(publicIntroKey);
  const previous = current && Buffer.from(await current.arrayBuffer()).toString("utf8");
  if (previous === body) return; // A retry after a lost success response.
  assert.equal(previous ? publicIntroSchema.parse(JSON.parse(previous)).revision : 0, expectedRevision,
    "Public intro revision changed. Inspect the current publication before retrying.");
  assert.ok(!current || current.etag);
  await forEachReleaseFile([...media], ([file, bytes]) =>
    immutablePut(bucket, publicIntroMediaKey + file, bytes, { contentType: "image/webp" }));
  const saved = await bucket.put(publicIntroKey, body, {
    onlyIf: current ? { etagMatches: current.etag } : { etagDoesNotMatch: "*" },
  });
  const readBack = await bucket.get(publicIntroKey);
  assert.equal(readBack && Buffer.from(await readBack.arrayBuffer()).toString("utf8"), body,
    saved ? "Public intro read-back changed" : "Concurrent public intro publication");
}

async function main() {
  const [action, source, option, ...extra] = process.argv.slice(2);
  assert.ok(action === "check" || action === "publish", "Use check or publish");
  assert.ok(!extra.length && /^--expected-revision=(?:0|[1-9][0-9]*)$/.test(option ?? ""));
  const expected = Number(option.split("=")[1]);
  const release = preparePublicIntro(source ?? "", expected + 1);
  if (action === "publish") {
    const account = process.env.CLOUDFLARE_ACCOUNT_ID;
    const token = process.env.CLOUDFLARE_API_TOKEN;
    await preflightReleaseBucket({ account, token });
    const bucket = await openFrontendReleaseBucket({ account, token });
    try { await publishPublicIntro(bucket, release, expected); }
    finally { bucket.close(); }
    console.log(JSON.stringify({ source, revision: expected + 1, media: release.media.size }));
  } else {
    console.log(JSON.stringify(release.snapshot, null, 2));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
