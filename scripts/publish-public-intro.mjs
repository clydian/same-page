import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { supportedLocales } from "../src/i18n/locales.ts";
import { productIntro, publicIntroPointerSchema, publicIntroSchema } from "../src/shared/public-intro.ts";
import {
  publicIntroKey, publicIntroMediaKey, publicIntroMediaLimit, publicIntroMediaPrefix, publicIntroPath,
  publicIntroPointerKey, publicIntroSnapshotKey, publicIntroSnapshotLimit,
} from "../src/shared/public-intro-paths.ts";
import { immutablePut, openFrontendReleaseBucket } from "./frontend-release.mjs";
import { forEachReleaseFile } from "./release-files.mjs";
import { releaseRequest } from "./release-request.mjs";

const mediaDirectory = "src/client/assets/home";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

function git(args, cwd) {
  return execFileSync("git", args, { cwd, maxBuffer: publicIntroMediaLimit + 1 });
}

export function isAncestor(older, newer, cwd = process.cwd()) {
  const result = spawnSync("git", ["merge-base", "--is-ancestor", older, newer], { cwd });
  assert.ok(result.status === 0 || result.status === 1, "Public introduction source history is unavailable");
  return result.status === 0;
}

function messagePaths(messages, prefix = "") {
  return Object.entries(messages).flatMap(([key, value]) => {
    assert.ok(!key.includes("."));
    const path = prefix + key;
    return typeof value === "string" ? [path] : messagePaths(value, path + ".");
  });
}

export function preparePublicIntro(source, { cwd = process.cwd(), fixture = false } = {}) {
  assert.match(source, /^[a-f0-9]{40}$/);
  const read = file => fixture ? readFileSync(join(cwd, file)) : git(["show", `${source}:${file}`], cwd);
  if (!fixture) {
    const catalogs = git(["ls-tree", "-r", "--name-only", "-z", source, "--", "src/i18n/messages/"], cwd)
      .toString().split("\0").filter(file => file.endsWith("/public-intro.json"));
    assert.deepEqual(catalogs.sort(), supportedLocales.map(locale => `src/i18n/messages/${locale}/public-intro.json`).sort(),
      "Public introduction must have exactly the supported language catalogs");
  }
  const media = new Map();
  const urls = new Map();
  const asset = name => {
    if (urls.has(name)) return urls.get(name);
    const bytes = read(mediaDirectory + "/" + name);
    assert.ok(bytes.length >= 20 && bytes.length <= publicIntroMediaLimit, `Invalid WebP size: ${name}`);
    assert.equal(bytes.toString("ascii", 0, 4), "RIFF", name);
    assert.equal(bytes.readUInt32LE(4) + 8, bytes.length, name);
    assert.equal(bytes.toString("ascii", 8, 12), "WEBP", name);
    assert.match(bytes.toString("ascii", 12, 16), /^VP8[ XL]$/, name);
    const file = hash(bytes) + ".webp";
    media.set(file, bytes);
    const url = publicIntroMediaPrefix + file;
    urls.set(name, url);
    return url;
  };
  const locales = Object.fromEntries(supportedLocales.map(locale => {
    const entry = JSON.parse(read(`src/i18n/messages/${locale}/entry.json`));
    const catalog = JSON.parse(read(`src/i18n/messages/${locale}/public-intro.json`));
    const valueAt = (messages, key) => key.split(".").reduce((message, part) => message?.[part], messages);
    const used = new Set();
    const text = key => {
      const shared = ["showcase.practice.singing.title", "showcase.practice.rhythm.title"].includes(key);
      if (!shared) used.add(key);
      const value = valueAt(shared ? entry : catalog, key);
      assert.equal(typeof value, "string", `${locale}: missing ${key}`);
      return value;
    };
    const content = productIntro(text, asset, locale);
    assert.deepEqual(messagePaths(catalog).sort(), [...used].sort(), `${locale}: public intro message keys`);
    return [locale, content];
  }));
  const files = fixture
    ? readdirSync(join(cwd, mediaDirectory))
    : git(["ls-tree", "--name-only", "-z", `${source}:${mediaDirectory}`], cwd).toString().split("\0").filter(Boolean);
  assert.deepEqual(files.sort(), [...urls.keys()].sort(), "Only referenced product-intro images may be published");
  // Verify the schema and size before the release job gets any write credentials.
  buildPublicIntroSnapshot({ source, locales }, Number.MAX_SAFE_INTEGER);
  return { source, locales, media };
}

export function buildPublicIntroSnapshot({ source, locales }, revision) {
  const snapshot = publicIntroSchema.parse({ version: 1, source, locales, revision });
  const body = JSON.stringify(snapshot);
  assert.ok(Buffer.byteLength(body) <= publicIntroSnapshotLimit, "Product introduction exceeds snapshot size limit");
  return { snapshot, body };
}

const readObject = async object => JSON.parse(Buffer.from(await object.arrayBuffer()));

export async function publishPublicIntro(bucket, candidate, { ancestor = isAncestor } = {}) {
  const current = await bucket.get(publicIntroPointerKey);
  const pointer = current ? publicIntroPointerSchema.parse(await readObject(current)) : null;
  if (pointer?.source === candidate.source || pointer && ancestor(candidate.source, pointer.source)) {
    return { status: "already-published", ...pointer };
  }
  if (pointer) assert.ok(ancestor(pointer.source, candidate.source), "Public introduction requires forward main history");
  const legacy = pointer ? null : await bucket.get(publicIntroKey);
  const prior = legacy ? publicIntroSchema.safeParse(await readObject(legacy)) : null;
  const revision = (pointer?.revision ?? (prior?.success ? prior.data.revision : 0)) + 1;
  const { body } = buildPublicIntroSnapshot(candidate, revision);
  const snapshot = hash(body);

  await forEachReleaseFile([...candidate.media], ([file, bytes]) =>
    immutablePut(bucket, publicIntroMediaKey + file, bytes, { contentType: "image/webp" }));
  // Keep this and all previous snapshots addressable even after the pointer moves.
  await immutablePut(bucket, publicIntroSnapshotKey + snapshot + ".json", body);
  const next = { revision, source: candidate.source, snapshot, previous: pointer?.snapshot ?? null };
  assert.ok(!current || current.etag, "Missing current pointer ETag");
  const saved = await bucket.put(publicIntroPointerKey, JSON.stringify(next), {
    onlyIf: current ? { etagMatches: current.etag } : { etagDoesNotMatch: "*" },
  });
  assert.ok(saved, "Concurrent public introduction publication; rerun verification against main");
  return { status: "published", ...next };
}

async function verifyOnline(origin) {
  assert.equal(new URL(origin).protocol, "https:");
  const snapshot = await releaseRequest("Published product introduction", new URL(publicIntroPath, origin), {
    init: { cache: "no-store", redirect: "error" }, retryRead: true,
    read: async response => {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      return publicIntroSchema.parse(await response.json());
    },
  });
  assert.ok(supportedLocales.every(locale => snapshot.locales[locale]), "Published introduction is missing a language");
  const { overview, notes, player, practice } = snapshot.locales["zh-Hans"];
  const media = new Set([overview, ...notes.items, player, ...practice.items].flatMap(item => [item.illustration, item.animation]));
  await forEachReleaseFile([...media], url => releaseRequest("Published product introduction image", new URL(url, origin), {
    init: { method: "HEAD", redirect: "error" }, retryRead: true,
    read: response => {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Content-Type"), "image/webp");
    },
  }));
  console.log(JSON.stringify({ source: snapshot.source, revision: snapshot.revision, media: media.size }));
}

async function main() {
  const [action, input, ...extra] = process.argv.slice(2);
  assert.ok(!extra.length && input && ["check", "publish", "verify-online"].includes(action));
  if (action === "verify-online") return verifyOnline(input);
  const candidate = preparePublicIntro(input);
  if (action === "check") {
    console.log(JSON.stringify({ source: input, locales: Object.keys(candidate.locales), media: candidate.media.size }));
    return;
  }
  assert.ok(isAncestor(input, "refs/remotes/origin/main"), "Only commits on remote main may publish");
  const credentials = {
    accessKeyId: process.env.PUBLIC_INTRO_R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.PUBLIC_INTRO_R2_SECRET_ACCESS_KEY,
    sessionToken: process.env.PUBLIC_INTRO_R2_SESSION_TOKEN || undefined,
  };
  const bucket = await openFrontendReleaseBucket({ account: process.env.PUBLIC_INTRO_R2_ACCOUNT_ID, credentials });
  try { console.log(JSON.stringify(await publishPublicIntro(bucket, candidate))); }
  finally { bucket.close(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
