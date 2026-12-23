import assert from "node:assert/strict";

type Output = { type: "asset" } | {
  type: "chunk";
  fileName: string;
  imports: string[];
  code: string;
  isEntry: boolean;
  moduleIds: readonly string[];
};

// Follow static imports only. A cached script still needs to be parsed and run.
export function verifyClientScripts(bundle: Record<string, Output>) {
  const chunks = Object.values(bundle).filter(output => output.type === "chunk");
  const entry = chunks.find(chunk => chunk.isEntry && chunk.fileName.startsWith("assets/index-"));
  const metronome = chunks.find(chunk => chunk.moduleIds.some(id =>
    id.replaceAll("\\", "/").endsWith("/metronome/metronome-page.tsx")));
  assert.ok(entry && metronome, "Missing app or metronome entry");
  const visited = new Set<string>();
  let bytes = 0;
  function visit(name: string) {
    if (visited.has(name)) return;
    visited.add(name);
    const chunk = bundle[name];
    assert.ok(chunk?.type === "chunk", `Missing script: ${name}`);
    assert.ok(!/\/musicxml-engine-/.test(name) &&
      !chunk.moduleIds.some(id => id.replaceAll("\\", "/").includes("/@coderline/alphatab/")),
      `App or metronome loads the score engine: ${name}`);
    bytes += Buffer.byteLength(chunk.code);
    chunk.imports.forEach(visit);
  }
  visit(entry.fileName);
  const app = bytes;
  visit(metronome.fileName);
  const report = { app, metronome: bytes };
  assert.ok(app <= 1_330_000 && bytes <= 1_370_000, `Initial JS budget exceeded: ${JSON.stringify(report)}`);
  return report;
}
