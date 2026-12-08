import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createBrowserBuildWorkspace, readBrowserBuildPair } from "./browser-build-workspace.mjs";
import { frontendManifest, uploadFrontend } from "./frontend-release.mjs";
import { sealRelease } from "./release-artifact.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

export async function prepareSameOriginReleasePair({ stableDist = "dist", candidateWorkspace, previousDist } = {}) {
  const original = JSON.parse(await readFile(join(stableDist, "client/build.json"), "utf8"));
  assert.match(original.buildId, /^[a-f0-9]{40}$/);
  assert.equal(original.assetBase, "/_releases/" + original.buildId + "/", "first build with SAME_PAGE_RELEASE_CHANNELS=1");
  await mkdir("artifacts/verification", { recursive: true });
  const directory = await mkdtemp(resolve("artifacts/verification/") + "/same-origin-releases-");
  let workspace;
  const dispose = () => Promise.all([workspace?.dispose(), rm(directory, { recursive: true, force: true })]);
  try {
    if (!candidateWorkspace) {
      workspace = await createBrowserBuildWorkspace();
      await workspace.build(randomBytes(20).toString("hex"), { channels: true, connections: false });
    }
    const cwd = candidateWorkspace ?? workspace.cwd;
    const [stableBuild, candidateBuild] = await readBrowserBuildPair([stableDist, join(cwd, "dist")], true);
    const { buildId: stable } = stableBuild;
    const { buildId: candidate } = candidateBuild;
    const prepare = async (role, dist, sha) => {
      const cwd = join(directory, role);
      await mkdir(cwd);
      await Promise.all([
        cp(dist, join(cwd, "dist"), { recursive: true }),
        ...["wrangler.jsonc", "package-lock.json", "migrations"].map(name =>
          cp(name, join(cwd, name), { recursive: true })),
      ]);
      await sealRelease({ cwd, sha });
      return { cwd, manifest: await frontendManifest(cwd, sha),
        contract: JSON.parse(await readFile(join(cwd, "dist/release-storage.json"), "utf8")) };
    };
    const a = await prepare("stable", stableBuild.dist, stable);
    const b = await prepare("candidate", candidateBuild.dist, candidate);
    let previous, older;
    if (previousDist) {
      previous = JSON.parse(await readFile(join(previousDist, "client/build.json"), "utf8")).buildId;
      older = await prepare("previous", previousDist, previous);
    }
    assert.equal(a.manifest.storageDigest, b.manifest.storageDigest, "entry test needs the same storage contract in both builds");
    assert.notEqual(a.manifest.files["sw.js"].sha256, b.manifest.files["sw.js"].sha256);
    return {
      stable, candidate, previous, cwd, dispose,
      async seed({ DB, FRONTEND_RELEASES: bucket }, signal) {
        for (const artifact of older ? [a, b, older] : [a, b]) {
          signal.throwIfAborted();
          const digest = await uploadFrontend({ bucket, ...artifact });
          await DB.prepare("INSERT INTO frontend_releases VALUES(?,?,?,?,1)")
            .bind(artifact.manifest.buildId, digest, artifact.manifest.contract, Date.now()).run();
        }
        // Seed the promotion prerequisite for these two compatible fixture
        // builds. This stands in for the separate Chromium/WebKit release gate.
        const stableProbe = a.manifest.probeDigest, candidateProbe = b.manifest.probeDigest;
        const proof = JSON.stringify({ version: 1, passed: true, stable, candidate, stableProbe, candidateProbe,
          engines: ["chromium", "webkit"] });
        await bucket.put("compatibility/" + candidate + "/" + stable + ".json", proof);
        await DB.batch([
          DB.prepare("INSERT INTO release_channels VALUES(1,?,?,1)").bind(stable, candidate),
          DB.prepare("INSERT INTO release_compatibility VALUES(?,?,?,?,?)")
            .bind(candidate, stable, candidateProbe, stableProbe, sha256(proof)),
        ]);
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
