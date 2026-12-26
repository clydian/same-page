// Run on the same Linux architecture as deploy. Reuse npm ci's locked
// installation without shipping the entire browser and application toolchain.
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";

const packages = new Set();
function include(name, parent = ".", optional = false) {
  const resolve = createRequire(path.resolve(parent, "package.json")).resolve;
  const directory = resolve.paths(name).map(root => path.join(root, name))
    .find(dir => existsSync(path.join(dir, "package.json")));
  if (!directory && optional) return;
  if (!directory) throw new Error(`Missing release dependency: ${name}`);
  const local = path.relative(process.cwd(), directory);
  if (!local.startsWith("node_modules/") && !local.startsWith("android/node_modules/")) {
    throw new Error("Release tools must come from the workspace");
  }
  if (packages.has(local)) return;
  packages.add(local);
  const pkg = JSON.parse(readFileSync(path.join(local, "package.json")));
  for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) include(dep, local, Object.hasOwn(pkg.optionalDependencies ?? {}, dep));
}

include("wrangler");
include("zod");
include("@aws-sdk/client-s3", "android");
// A package directory already contains all its nested dependencies.
const roots = [...packages].filter(dir => dir.split("node_modules/").length === 2);
execFileSync("tar", ["--zstd", "-cf", "tools.tar.zst", "node_modules/.bin/wrangler", ...roots]);
