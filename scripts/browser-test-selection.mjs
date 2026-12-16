import assert from "node:assert/strict";

const library = {
  visual: ["drive-entry", "drive-settings", "drive-navigation", "drive-navigation-settings", "drive-library-lifecycle", "join-keyboard", "upload-queue", "responsive-navigation", "shared-layer-management"],
  smoke: ["storage-smoke", "offline-entry-smoke"],
};
// Extended matrices are advisory for beta; changed ones also run on PRs.
// New files default to the blocking gate until deliberately classified here.
const extended = {
  visual: ["continuous-reader-layout", "diagnostics", "drive-context-attachments", "drive-navigation-settings", "drive-navigation", "drive-settings", "experience-continuity", "highlighter-nib", "invite-feedback", "join-keyboard-extended", "layer-panel-layout", "layer-preferences", "navigation-freshness", "pdf-share", "pencil-writing", "reader-canvas-layering", "reader-experience", "reader-navigation", "reader-presentation", "reader-render-recovery", "reader-scrubber", "reader-settlement", "reader-status", "reader-text-layout", "reader-ux", "reader-zoom", "reading-state", "safe-area", "ui-simplification", "uiux-return", "upload-queue"],
  smoke: ["admin-workbench", "connection-sampling", "diagnostic-reports", "file-touch-links", "invite-connection-failover", "loading-stability", "musicxml-audio-startup", "musicxml-cursor-overflow", "musicxml-native-selection", "musicxml-playback", "musicxml-startup", "pdf-codecs-smoke", "playback-load-failure", "playback-preparation", "playback-scrub", "playback-ux", "practice-compare", "practice-focus", "practice-loop", "practice-reader-layout", "practice-rhythm", "practice-score-entry", "practice-unified-controls"],
};

// Only direct, runnable core specs from a single suite can opt into a
// smaller PR run. Renames include the deleted path in the unfiltered diff.
export function changedCoreSpecs({ suite, entries, changedFiles, eventName }) {
  if (eventName !== "pull_request" || !changedFiles?.length) return null;
  const directory = suite === "visual" ? "visual-report" : "browser-tests";
  const changed = new Set(changedFiles);
  const matches = entries.filter(file => file.endsWith(".test.mjs") && changed.has(`${directory}/${file}`) &&
    !extended[suite].includes(file.slice(0, -".test.mjs".length)));
  return matches.length === changed.size ? matches.sort() : null;
}

// Select the complete scope and reject empty shards. Visual tests retain
// native Node shards; the smoke runner partitions by recorded file cost.
export function selectBrowserTests({ suite, group = "all", shard = "1/1", entries }) {
  assert.ok(Object.hasOwn(library, suite), "Expected visual|smoke");
  assert.ok(["all", "library", "gate", "extended"].includes(group), "Unknown browser group");
  assert.match(shard, /^[1-9]\d*\/[1-9]\d*$/, "Expected shard index/count");
  const [index, count] = shard.split("/").map(Number);
  assert.ok(Number.isSafeInteger(index) && Number.isSafeInteger(count) && index <= count, "Invalid shard range");
  const available = [...new Set(entries.filter(file => file.endsWith(".test.mjs")))].sort();
  const deferred = extended[suite].map(name => `${name}.test.mjs`).sort();
  if (["gate", "extended", "library"].includes(group)) assert.ok(deferred.every(file => available.includes(file)), "Extended browser test file is missing");
  const files = group === "all" ? available : group === "gate" ? available.filter(file => !deferred.includes(file)) : group === "extended" ? deferred : library[suite].map(name => `${name}.test.mjs`).filter(file => !deferred.includes(file)).sort();
  assert.ok(files.length >= count, "Refusing empty browser test shards");
  assert.ok(files.every(file => available.includes(file)), "Selected browser test file is missing");
  return files;
}

// Rounded CI wall times per file (seconds), including fixture setup.
// Connections and preview notes reflect runs 47796425028 and 47796649628.
// Sight-singing continuity reflects run 48340752107.
// Core costs recalibrated from 49225730493, 49225909662, 49225929191 and 49226285370.
const smokeCosts = {
  "access-smoke": 25,
  "admin-workbench": 35,
  "annotations-smoke": 20,
  "app-settings": 10,
  "appearance": 35,
  "attachment-revision-cors": 75,
  "attachments-smoke": 40,
  "connections": 100,
  "connection-sampling": 50,
  "diagnostic-reports": 20,
  "file-touch-links": 40,
  "free-trial-smoke": 15,
  "install-onboarding-smoke": 20,
  "invite-entry-smoke": 25,
  "invite-connection-failover": 90,
  "loading-stability": 25,
  "music-glossary": 10,
  "musicxml-audio-clock": 15,
  "musicxml-audio-startup": 40,
  "musicxml-audio-session": 25,
  "musicxml-cursor-overflow": 25,
  "musicxml-native-selection": 30,
  "musicxml-playback": 75,
  "musicxml-solfege": 75,
  "musicxml-startup": 65,
  "offline-entry-smoke": 55,
  "opus-playback": 50,
  "outbox-browser": 5,
  "pdf-codecs-smoke": 45,
  "pdf-replacement-trash": 30,
  "piano": 20,
  "pitch-monitor-spectrogram": 15,
  "playback-load-failure": 80,
  "playback-scrub": 35,
  "playback-ux": 35,
  "playback-preparation": 45,
  "practice-compare": 60,
  "practice-focus": 60,
  "practice-loop": 35,
  "practice-panel-safe-area": 25,
  "practice-reader-layout": 35,
  "practice-rhythm": 50,
  "practice-score-entry": 30,
  "practice-unified-controls": 30,
  "preview-notes-smoke": 50,
  "reader-first-page": 10,
  "reader-practice-exit": 25,
  "resilient-update": 100,
  "rhythm-practice-controls": 10,
  "rhythm-practice-review": 45,
  "sight-singing-continuity": 55,
  "sight-singing-part-lines": 15,
  "sight-singing-solfege": 10,
  "standalone-metronome": 15,
  "storage-smoke": 15
};

export function partitionSmokeTests(files, shard) {
  const [index, count] = shard.split("/").map(Number);
  const buckets = Array.from({ length: count }, () => ({ cost: 0, files: [] }));
  const cost = file => smokeCosts[file.replace(/\.test\.mjs$/, "")] ?? 25;
  for (const file of [...files].sort((a, b) => cost(b) - cost(a) || a.localeCompare(b))) {
    const bucket = buckets.reduce((best, candidate) => candidate.cost < best.cost ? candidate : best);
    bucket.files.push(file); bucket.cost += cost(file);
  }
  return buckets[index - 1].files.sort();
}
