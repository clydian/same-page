import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { storageContractFiles } from "./release-contract.mjs";
import { changedCoreSpecs, selectBrowserTests } from "./browser-test-selection.mjs";

const sharedInfrastructure = new Set([
  "package.json", "package-lock.json", "vite.config.ts", "wrangler.jsonc",
  ".github/workflows/ci.yml", ".github/workflows/browser-extended.yml",
]);

// Only narrow existing, local implementations. Every unlisted test (including
// new files) remains blocking. Shared code, CSS, auth, storage, releases,
// dependencies and unfamiliar areas fall back to the whole gate.
// These depend on auth, public policies, fixtures or the service worker, none
// of which are eligible local paths. Editing the spec still selects it.
const boundaryOnly = {
  visual: ["auth-methods", "fixtures", "join-code-ime", "policy-pages"],
  smoke: ["resilient-update"],
};
const specialties = [
  {
    paths: /^(src\/client\/(reader|annotations)\/|src\/client\/routes\/reader-page\.tsx$)/,
    visual: [
      "continuous-page-editing", "highlighter-regression", "pdf-export", "reader-annotation-stability",
      "pencil-entry", "shared-layer-management",
      "reader-drive-ux", "reader-immersive", "reader-mobile-editing", "reader-native-selection",
    ],
    smoke: [
      "appearance", "attachment-revision-cors", "attachments-smoke", "reader-lasso", "reader-shapes",
      "reader-practice-exit", "pdf-replacement-trash",
    ],
  },
  {
    paths: /^(src\/client\/(score-library|materials)\/|src\/client\/routes\/choir-page\.tsx$|worker\/(materials|scores|attachments)\/)/,
    visual: [
      "drive-entry", "drive-library-lifecycle", "drive-native-selection", "offline-library",
      "responsive-navigation", "reader-drive-ux", "pdf-export", "shared-layer-management",
    ],
    smoke: [
      "attachments-smoke", "attachment-revision-cors", "drive-materials", "materials-offline",
      "pdf-replacement-trash", "reader-practice-exit", "transcription",
    ],
  },
  {
    paths: /^(src\/client\/(playback|sight-singing|rhythm-practice|metronome)\/|worker\/sight-singing\/)/,
    visual: ["workspace-tabs"],
    smoke: [
      "appearance", "attachment-revision-cors", "attachments-smoke", "reader-practice-exit",
      "musicxml-audio-clock", "musicxml-audio-session", "musicxml-audio-suspension", "musicxml-solfege",
      "opus-playback", "pitch-monitor-permission", "pitch-monitor-recovery", "practice-catalog", "practice-panel-safe-area", "rhythm-practice-controls", "rhythm-practice-review",
      "sight-singing-audio", "sight-singing-continuity", "sight-singing-layout", "sight-singing-part-lines",
      "sight-singing-question-range", "sight-singing-result-marks", "sight-singing-solfege",
      "sight-singing-upload-validation", "standalone-metronome", "piano", "transcription", "connections",
    ],
  },
  {
    paths: /^src\/client\/(routes\/(workspace-page|microphone-guide)\.tsx$|pitch-monitor\/|piano\/use-piano-display\.ts$)/,
    visual: ["workspace-tabs", "responsive-navigation"],
    smoke: [
      "piano", "music-glossary", "pitch-monitor-permission", "pitch-monitor-recovery", "pitch-monitor-spectrogram", "standalone-metronome", "sight-singing-continuity",
      "rhythm-practice-controls", "app-settings", "transcription",
    ],
  },
  // The display hook is also imported by App, so keep the workspace scope above.
  // Piano and glossary controls are shared with the reader, not with other tools.
  {
    paths: /^src\/client\/piano\//,
    visual: ["workspace-tabs", "responsive-navigation"],
    smoke: ["piano", "app-settings"],
  },
  {
    paths: /^src\/client\/music-glossary\//,
    visual: ["workspace-tabs", "responsive-navigation"],
    smoke: ["music-glossary", "app-settings"],
  },
  {
    paths: /^(src\/client|worker)\/transcription\//,
    visual: ["workspace-tabs"],
    smoke: ["transcription"],
  },
  {
    paths: /^worker\/lifecycle\/routes\.ts$/,
    visual: ["drive-entry"],
    smoke: [
      "attachments-smoke", "attachment-revision-cors", "connections", "drive-materials", "materials-offline",
      "install-onboarding-smoke", "sight-singing-continuity", "transcription",
    ],
  },
];

// Ignore specs only when judging the product area. The runner adds every
// changed spec below, independently of whether its area was selected.
function localGate(suite, files, changedFiles) {
  const sources = changedFiles.filter(file => !/^(browser-tests|visual-report)\/[^/]+\.test\.mjs$/.test(file)
    && !/^(src\/client|worker)\/.+\.test\.tsx?$/.test(file) && !/^docs\/.+\.md$/.test(file));
  if (!sources.length || !sources.every(file => /\.tsx?$/.test(file) && !storageContractFiles.includes(file)
      && specialties.some(area => area.paths.test(file)))) return files;
  const relevant = specialties.filter(area => sources.some(file => area.paths.test(file)));
  const specialized = new Set([...boundaryOnly[suite], ...specialties.flatMap(area => area[suite])]);
  const keep = new Set(relevant.flatMap(area => area[suite]));
  return files.filter(file => {
    const name = file.slice(0, -".test.mjs".length);
    return !specialized.has(name) || keep.has(name);
  });
}

// Keep both sides of renames, including unusual filenames. Only edits to
// existing paths can take the local product shortcut.
export function browserChanges({ cwd = process.cwd(), base }) {
  try {
    assert.match(base, /^[a-f0-9]{40}$/);
    // Scope trust to this read for container checkouts owned by the runner.
    const fields = execFileSync("git", ["-c", `safe.directory=${cwd}`, "diff", "--name-status", "--no-renames", "-z", base, "HEAD", "--"],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).split("\0");
    assert.equal(fields.pop(), "");
    assert.equal(fields.length % 2, 0);
    const changedFiles = [];
    let modifiedOnly = true;
    for (let i = 0; i < fields.length; i += 2) {
      if (fields[i] !== "M") modifiedOnly = false;
      changedFiles.push(fields[i + 1]);
    }
    return { changedFiles, modifiedOnly };
  } catch { return { changedFiles: null, modifiedOnly: false }; }
}

export function planBrowserTests({ suite, entries, changedFiles, modifiedOnly, group = "gate", eventName }) {
  assert.ok(["gate", "library"].includes(group), "Expected a core test scope");
  const directory = suite === "visual" ? "visual-report" : "browser-tests";
  const allCore = selectBrowserTests({ suite, group: "gate", entries });
  const extended = selectBrowserTests({ suite, group: "extended", entries });
  const focused = group === "gate" && changedCoreSpecs({ suite, entries, changedFiles, eventName });
  if (focused) return {
    required: focused, related: [],
    reason: "Only runnable core browser tests changed in this PR. Run every changed file.",
  };
  const changed = new Set(changedFiles ?? []);
  const broad = changedFiles === null || [...changed].some(file => sharedInfrastructure.has(file) ||
    (file.startsWith("scripts/") && !/\.test\.[cm]?[jt]sx?$/.test(file)) ||
    // Fixtures cross the visual/smoke directories. Broaden both instead of
    // maintaining a source-to-consumer map that can silently drift.
    ((file.startsWith("visual-report/") || file.startsWith("browser-tests/")) && !file.endsWith(".test.mjs")));
  const changedTests = entries.filter(file => file.endsWith(".test.mjs") && changed.has(`${directory}/${file}`));
  const scopeCore = group === "library" ? selectBrowserTests({ suite, group, entries })
    : eventName === "pull_request" && changedFiles && modifiedOnly ? localGate(suite, allCore, changedFiles) : allCore;
  const required = [...new Set([...(broad ? allCore : scopeCore), ...changedTests.filter(file => allCore.includes(file))])].sort();
  const related = broad ? extended : extended.filter(file => changedTests.includes(file));
  return {
    required, related,
    reason: changedFiles === null ? "Comparison unavailable: run the complete suite, retaining core/advisory policy."
      : broad ? "Shared test infrastructure changed: broaden this suite."
        : scopeCore.length < allCore.length ? "Local scope plus changed tests; all selected core tests block."
        : "Core scope plus changed tests; changed extended tests remain advisory.",
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const changes = browserChanges({ base: process.argv[2] });
  const plans = Object.fromEntries([["visual", "visual-report"], ["smoke", "browser-tests"]].map(([suite, directory]) =>
    [suite, planBrowserTests({ suite, entries: readdirSync(directory), ...changes, eventName: process.env.GITHUB_EVENT_NAME })]));
  for (const [suite, plan] of Object.entries(plans)) {
    console.log(`${suite}: ${JSON.stringify(plan)}`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,
      `${suite}=${plan.related.length > 0}\n${suite}-count=${Math.min(2, plan.related.length)}\n${suite}-shards=${JSON.stringify(Array.from({ length: Math.min(2, plan.related.length) }, (_, i) => i + 1))}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `## PR browser test selection\n\n${Object.entries(plans).map(([suite, plan]) =>
      `### ${suite}\n\n${plan.reason}\n\nRequired when selected: ${plan.required.join(", ")}\n\nRelated (advisory): ${plan.related.join(", ") || "none"}\n`).join("\n")}`);
}
