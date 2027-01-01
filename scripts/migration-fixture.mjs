import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_splitSqlQuery } from "wrangler";
import { openFixtureStorage } from "./fixture-storage.mjs";

// Every suite owns a fresh local D1. Close workerd before letting the actual
// deployment helpers use Wrangler CLI against this same private store.
export async function createMigrationFixture() {
  const root = await mkdtemp(join(tmpdir(), "same-page-migration-"));
  let platform;
  async function close() {
    await platform?.dispose();
    platform = undefined;
  }
  async function execute(sql) {
    platform ??= await openFixtureStorage(root, new URL("../wrangler.jsonc", import.meta.url));
    const { DB } = platform.env;
    const statements = unstable_splitSqlQuery(sql);
    const results = await DB.batch(statements.map(statement => DB.prepare(statement)));
    assert.equal(results.length, statements.length);
    assert(results.every(result => result.success));
    return results.map(result => result.results);
  }
  return {
    execute,
    async applyMigrations(...names) {
      for (const name of names) {
        await execute(await readFile(new URL("../migrations/" + name, import.meta.url), "utf8"));
      }
    },
    async runCli(callback) {
      await close();
      return callback(["--local", "--persist-to", root]);
    },
    async dispose() {
      try { await close(); }
      finally { await rm(root, { recursive: true, force: true }); }
    },
  };
}
