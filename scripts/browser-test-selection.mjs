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

// Rounded top-level TAP seconds, counting nested tests only once.
// Core observations: 49729740138, 49790156985, 49829446384 and 49835480416.
// Refresh changed journeys and new files from 50633077258, excluding removed cases.
const smokeCosts = {
  "access-smoke": 10,
  "admin-workbench": 35,
  "annotations-smoke": 20,
  "app-settings": 10,
  "appearance": 25,
  "attachment-revision-cors": 70,
  "attachments-smoke": 35,
  "connection-sampling": 50,
  "connections": 70,
  "diagnostic-reports": 20,
  "drive-materials": 20,
  "drive-usage": 10,
  "file-touch-links": 40,
  "free-trial-smoke": 10,
  "install-onboarding-smoke": 20,
  "invite-connection-failover": 90,
  "invite-entry-smoke": 20,
  "library-download": 15,
  "loading-stability": 25,
  "materials-offline": 30,
  "music-glossary": 10,
  "musicxml-audio-clock": 10,
  "musicxml-audio-session": 15,
  "musicxml-audio-startup": 40,
  "musicxml-audio-suspension": 20,
  "musicxml-cursor-overflow": 25,
  "musicxml-native-selection": 30,
  "musicxml-playback": 75,
  "musicxml-solfege": 30,
  "musicxml-startup": 65,
  "offline-entry-smoke": 75,
  "opus-playback": 35,
  "outbox-browser": 5,
  "pdf-codecs-smoke": 45,
  "pdf-replacement-trash": 20,
  "piano": 20,
  "pitch-monitor-permission": 10,
  "pitch-monitor-recovery": 45,
  "pitch-monitor-spectrogram": 10,
  "playback-load-failure": 80,
  "playback-preparation": 45,
  "playback-scrub": 35,
  "playback-ux": 35,
  "practice-compare": 60,
  "practice-focus": 60,
  "practice-loop": 35,
  "practice-catalog": 25,
  "practice-panel-safe-area": 30,
  "practice-reader-layout": 35,
  "practice-rhythm": 50,
  "practice-score-entry": 30,
  "practice-unified-controls": 30,
  "preview-notes-smoke": 30,
  "reader-first-page": 5,
  "reader-lasso": 10,
  "reader-practice-exit": 15,
  "reader-shapes": 20,
  "resilient-update": 35,
  "rhythm-practice-controls": 5,
  "rhythm-practice-review": 45,
  "sight-singing-audio": 20,
  "sight-singing-continuity": 50,
  "sight-singing-layout": 15,
  "sight-singing-part-lines": 10,
  "sight-singing-question-range": 30,
  "sight-singing-result-marks": 25,
  "sight-singing-solfege": 10,
  "sight-singing-upload-validation": 20,
  "standalone-metronome": 10,
  "storage-smoke": 10,
  "transcription": 25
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
