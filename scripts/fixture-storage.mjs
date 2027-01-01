import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// The seeding proxy shares local storage with Wrangler CLI or Vite, but doesn't
// run the app Worker and therefore cannot export its internal NoteEvents class.
export async function openFixtureStorage(statePath, workerConfigPath) {
  const { getPlatformProxy } = await import("wrangler");
  const { compatibility_date, d1_databases, r2_buckets, vars } = JSON.parse(await readFile(workerConfigPath, "utf8"));
  const configPath = join(statePath, "storage.json");
  await writeFile(configPath, JSON.stringify({
    compatibility_date, d1_databases, r2_buckets,
    vars: { INVITE_SECRET: vars?.INVITE_SECRET },
  }));
  return getPlatformProxy({
    configPath, persist: { path: join(statePath, "v3") }, remoteBindings: false, envFiles: [],
  });
}
