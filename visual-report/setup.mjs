import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { startViteServer } from "../scripts/vite-server.mjs";

let server;

async function visualWorker({ configPath }) {
  const config = JSON.parse(await readFile(configPath, "utf8"));
  config.main = fileURLToPath(new URL("./worker.mjs", import.meta.url));
  // The stateless visual entry does not export the production DO classes.
  delete config.durable_objects;
  delete config.migrations;
  await writeFile(configPath, JSON.stringify(config));
}

// Only the stateless dev server is shared. Every test still owns its browser
// contexts, IndexedDB, API routes and fixture responses.
export async function globalSetup() {
  if (!process.env.LAYOUT_TEST_ORIGIN) {
    server = await startVisualServer({ script: "dev" });
    process.env.LAYOUT_TEST_ORIGIN = server.origin;
  }
}

export async function globalTeardown() {
  await server?.stop();
}

// Individual test files remain runnable directly without global setup.
export async function startVisualServer(options) {
  return process.env.LAYOUT_TEST_ORIGIN
    ? { origin: process.env.LAYOUT_TEST_ORIGIN, stop: async () => {} }
    : startViteServer(options.script === "dev" ? { ...options, prepare: visualWorker } : options);
}
