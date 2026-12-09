import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const rootDocuments = new Set(["README.md", "CONTEXT.md", "AGENTS.md"]);
const publicIntroContent = /^src\/(?:i18n\/messages\/[^/]+\/public-intro\.json|client\/assets\/home\/[^/]+\.webp)$/;
const publicIntroContract = new Set([
  ".github/workflows/ci.yml",
  "scripts/publish-public-intro.mjs",
  "src/i18n/locales.ts",
  "src/shared/public-intro.ts",
  "src/shared/public-intro-paths.ts",
  "worker/public-intro.ts",
]);
const checkNames = [
  "client",
  "worker",
  "visual",
  "pwa",
  "performance",
  "migration",
  "build",
  "deploy",
  "smoke",
];

export const coreBrowserShards = { visual: [1, 2], smoke: [1, 2, 3, 4] };

function isDocumentation(file) {
  return rootDocuments.has(file)
    || (file.startsWith("docs/") && file.endsWith(".md"))
    // Review evidence is never consumed by the application or build.
    || /^docs\/operations\/.+\.(?:png|jpe?g|webp)$/.test(file)
    || /^docs\/operations\/.+\/evidence\.json$/.test(file);
}

const checks = (enabled = []) => Object.fromEntries(
  checkNames.map((name) => [name, enabled.includes(name)]),
);
const allChecks = () => checks(checkNames);

// Audited presentation leaves: their only product consumer is ChoirPage.
// Shared state, identity, downloads, reader preloading and the route itself stay broad.
const libraryPresentation = new Set([
  "src/client/score-library/drive-settings-dialog.tsx",
  "src/client/score-library/drive-header.tsx",
  "src/client/score-library/upload-fab.tsx",
]);

export function determineCiScope({ cwd, eventName, event }) {
  const full = (reason) => ({ full: true, ...allChecks(), publicIntro: true, browserGroup: "all", reason });
  const baseSha = eventName === "pull_request"
    ? event?.pull_request?.base?.sha
    : eventName === "push" ? event?.before : undefined;
  if (!/^[a-f0-9]{40}$/.test(baseSha ?? "") || /^0+$/.test(baseSha)) {
    return full("No reliable comparison base; running all checks.");
  }

  const git = (...args) => execFileSync("git", args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    // PRs compare the entire change against the common ancestor. Pushes compare
    // the entire before/after range, including multi-commit and force pushes.
    const base = eventName === "pull_request"
      ? git("merge-base", baseSha, "HEAD").trim()
      : baseSha;
    // Disabling rename detection includes both paths. A code -> docs rename
    // must not hide the removed code. NUL delimiters also handle unusual names.
    const files = git("diff", "--name-only", "--no-renames", "-z", base, "HEAD", "--")
      .split("\0").filter(Boolean);
    if (files.length === 0) return full("No changed paths; running all checks.");
    const onlyDocuments = files.every(isDocumentation);
    if (onlyDocuments) {
      return {
        full: false,
        ...checks(),
        browserGroup: "all",
        base,
        reason: "Only documentation or review evidence changed; checking patch whitespace.",
      };
    }
    if (files.every(file => isDocumentation(file) || publicIntroContent.test(file))) {
      return {
        full: false,
        ...checks(),
        publicIntro: true,
        browserGroup: "all",
        base,
        reason: "Only independently published product introduction changed.",
      };
    }
    const browserGroup = files.every(file => isDocumentation(file) || libraryPresentation.has(file))
      ? "library" : "all";
    const selected = selectChecks(files);
    if (browserGroup === "library") selected.performance = false;
    if (selected.deploy) selected.build = true;
    return {
      full: true,
      ...selected,
      publicIntro: files.some(file => publicIntroContent.test(file) || publicIntroContract.has(file)
        || /^src\/i18n\/messages\/[^/]+\/entry\.json$/.test(file)),
      browserGroup,
      base,
      reason: `Selected checks for: ${files.join(", ")}`,
    };
  } catch {
    return full("Comparison history unavailable; running all checks.");
  }
}

function selectChecks(files) {
  const selected = new Set();
  for (const file of files) {
    const pathChecks = checksForPath(file);
    if (!pathChecks) return allChecks();
    for (const name of pathChecks) selected.add(name);
  }
  return checks([...selected]);
}

function checksForPath(file) {
  if (isDocumentation(file) || publicIntroContent.test(file)) return [];
  // These tools execute the web deployment and beta admission. Their fixes must
  // reach that job on main, even when the product source itself is unchanged.
  if (["scripts/frontend-release.mjs", "scripts/release-request.mjs", "android/publish.mjs"].includes(file)) return checkNames;
  // Android has its own build workflow; shell-only changes never deploy the web app.
  if (file.startsWith("android/")) return [];
  // Exercise changes to the production pipeline through its actual deploy job.
  if (file === ".github/workflows/ci.yml") return checkNames;
  if (file.startsWith(".github/")) {
    return checkNames.filter((name) => name !== "deploy");
  }
  if (["package.json", "package-lock.json", ".nvmrc", "vite.config.ts", "wrangler.jsonc"].includes(file)) {
    return checkNames;
  }
  if (file === "eslint.config.js" || file === "tsconfig.node.json") return [];
  if (file === "tsconfig.app.json") return ["client", "build", "deploy"];
  if (file === "tsconfig.worker.json") return ["worker", "build", "smoke", "deploy"];
  if (file === "tsconfig.json") return ["client", "worker", "build", "deploy"];
  if (["vitest.client.config.ts", "vitest.node.config.ts"].includes(file)) return ["client"];
  if (["vitest.worker.config.ts", "vitest.worker-unit.config.ts"].includes(file)) return ["worker"];

  if (file.startsWith("packages/player/")) {
    if (file.endsWith(".md")) return [];
    if (file.startsWith("packages/player/test/")) return ["client"];
    return ["client", "worker", "visual", "pwa", "performance", "build", "smoke", "deploy"];
  }
  if (file.startsWith("src/shared/")) {
    if (isTestPath(file)) return ["client"];
    const selected = ["client", "worker", "visual", "performance", "build", "smoke", "deploy"];
    // Both modules are bundled into the production Service Worker.
    if (["src/shared/read-transport.ts", "src/shared/public-asset-fetch.ts"].includes(file)) selected.push("pwa");
    return selected;
  }
  if (file.startsWith("src/test/")) return ["client"];
  if (file.startsWith("src/client/")) {
    if (isTestPath(file)) return ["client"];
    const selected = ["client", "visual", "performance", "build", "smoke", "deploy"];
    if (
      file === "src/client/main.tsx"
      || file === "src/client/app.tsx"
      || file.startsWith("src/client/auth/")
      || file.startsWith("src/client/offline/")
      || file.startsWith("src/client/platform/")
      || file.startsWith("src/client/components/reload-prompt")
      || file.startsWith("src/client/updates/")
      || file.startsWith("src/client/pwa-navigation")
    ) selected.push("pwa");
    return selected;
  }
  if (file.startsWith("worker/")) {
    return isTestPath(file) || file.startsWith("worker/test/")
      ? ["worker"]
      : ["worker", "build", "smoke", "deploy"];
  }
  if (file.startsWith("migrations/")) return ["worker", "migration", "build", "smoke", "deploy"];
  if (file === "scripts/browser-test-selection.mjs") return ["client", "visual", "build", "smoke"];
  // Both browser suites import the evidence recorder; the runner launches only these suites.
  if (["browser-tests/browser-evidence.mjs", "browser-tests/sanitize-browser-trace.py", "scripts/run-browser-tests.mjs"].includes(file)) return ["visual", "build", "smoke"];
  if (file.startsWith("browser-tests/")) return ["smoke", "build"];
  if (file === "visual-report/setup.mjs") return ["visual"];
  if (file.startsWith("visual-report/")) {
    return isTestPath(file) ? ["visual"] : ["visual", "performance", "build", "smoke"];
  }
  if (file.startsWith("public/") || file === "index.html") {
    return ["visual", "pwa", "performance", "build", "smoke", "deploy"];
  }
  if (file === "scripts/retire-image-consumer.mjs") return ["client", "build", "smoke", "deploy"];
  if (file.startsWith("scripts/")) {
    if (file.startsWith("scripts/ci-scope.")) return checkNames.filter(name => name !== "deploy");
    if (file.startsWith("scripts/verify-pwa-update.")) return ["client", "pwa"];
    if (
      file.startsWith("scripts/measure-loading-performance.")
      || file.startsWith("scripts/loading-performance-")
    ) return ["client", "performance", "build"];
    if (file.startsWith("scripts/backfill-score-file-names.")) {
      return ["client", "migration", "deploy"];
    }
    if (file.startsWith("scripts/verify-score-schema-migration.")) {
      return ["migration"];
    }
    // Shared or unknown verification tools fail closed without publishing product code.
    return checkNames.filter((name) => name !== "deploy");
  }
  return null;
}

function isTestPath(file) {
  return /(?:^|\/)\w[\w.-]*\.test\.[cm]?[jt]sx?$/.test(file);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let event = {};
  try {
    event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  } catch {
    // Missing or malformed event data must never suppress full verification.
  }
  const scope = determineCiScope({ cwd: process.cwd(), eventName: process.env.GITHUB_EVENT_NAME, event });
  if (!scope.full) {
    execFileSync("git", ["diff", "--check", scope.base, "HEAD", "--"], { stdio: "inherit" });
  }
  console.log(scope.reason);
  const identity = {
    source: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    tree: execFileSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim(),
    parents: execFileSync("git", ["show", "-s", "--format=%P", "HEAD"], { encoding: "utf8" }).trim(),
    base: scope.base ?? "unavailable (full verification)",
    event: process.env.GITHUB_EVENT_NAME ?? "local",
    attempt: process.env.GITHUB_RUN_ATTEMPT ?? "1",
    node: process.version,
  };
  console.log(`Verification identity: ${JSON.stringify(identity)}`);
  if (process.env.GITHUB_OUTPUT) {
    const outputs = {
      ...scope,
      visualShards: JSON.stringify(coreBrowserShards.visual),
      smokeShards: JSON.stringify(scope.browserGroup === "library" ? [1, 2] : coreBrowserShards.smoke),
    };
    const output = ["full", ...checkNames, "publicIntro", "browserGroup", "base", "visualShards", "smokeShards"]
      .map((name) => `${name}=${outputs[name] ?? ""}`)
      .join("\n");
    appendFileSync(process.env.GITHUB_OUTPUT, `${output}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const selected = checkNames.filter((name) => scope[name]);
    if (scope.publicIntro) selected.push("public introduction");
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `CI scope: ${selected.join(", ") || (scope.full ? "fast checks" : "documentation")}. ${scope.reason}\n\n`
      + `Verification identity:\n\n\`\`\`json\n${JSON.stringify(identity, null, 2)}\n\`\`\`\n`,
    );
  }
}
