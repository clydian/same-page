import { env } from "cloudflare:workers";
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import worker from "./index";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM rate_limits").run();
});
afterEach(() => vi.restoreAllMocks());

describe("independent scheduled cleanup tasks", () => {
  it("continues storage and rate-limit cleanup after lifecycle failure", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    await env.DB.prepare("INSERT INTO rate_limits VALUES ('expired-fixture', 1, 0)").run();
    const prepare = env.DB.prepare.bind(env.DB);
    const queries: string[] = [];
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      queries.push(sql);
      if (sql.startsWith("DELETE FROM user WHERE")) throw new Error("private-database-detail");
      return prepare(sql);
    });
    const context = createExecutionContext();
    worker.scheduled(createScheduledController(), env, context);
    await expect(waitOnExecutionContext(context)).rejects.toThrow("user_lifecycle_cleanup_failed");
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM rate_limits").first()).toEqual({ count: 0 });
    expect(queries.some((sql) => sql.includes("SELECT id, object_key FROM score_object_deletions"))).toBe(true);
    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  });

  it("cleans rate limits even when score cleanup fails, with a sanitized failure", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    await env.DB.prepare("INSERT INTO rate_limits VALUES ('private-identity', 1, 0)").run();
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      if (sql.includes("SELECT id FROM scores")) throw new Error("private-database-detail");
      return prepare(sql);
    });
    const context = createExecutionContext();
    worker.scheduled(createScheduledController(), env, context);
    await expect(waitOnExecutionContext(context)).rejects.toThrow("score_storage_cleanup_failed");
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM rate_limits").first())
      .toEqual({ count: 0 });
    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  });

  it("cleans later objects in the same run and retries a failed object on the next schedule", async () => {
    const failedKey = "synthetic-stale-pdf";
    const laterKey = "synthetic-stale-attachment";
    await env.SCORES_BUCKET.put(failedKey, "old PDF");
    await env.SCORES_BUCKET.put(laterKey, "old attachment");
    const enqueue = (id: string, key: string, createdAt: number) => env.DB.prepare(
      "INSERT INTO score_object_deletions (id, object_key, created_at) VALUES (?, ?, ?)",
    ).bind(id, key, createdAt);
    await env.DB.batch([enqueue("failed", failedKey, 1), enqueue("later", laterKey, 2)]);
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const deleteObject = env.SCORES_BUCKET.delete.bind(env.SCORES_BUCKET);
    const deletion = vi.spyOn(env.SCORES_BUCKET, "delete").mockImplementation(async key => {
      if (key === failedKey) throw new Error(`R2 rejected ${failedKey}`);
      return deleteObject(key);
    });
    const runScheduledCleanup = () => {
      const context = createExecutionContext();
      worker.scheduled(createScheduledController(), env, context);
      return waitOnExecutionContext(context);
    };
    const queued = async () => (await env.DB.prepare("SELECT id FROM score_object_deletions ORDER BY id").all()).results;

    await expect(runScheduledCleanup()).rejects.toThrow("score_storage_cleanup_failed");
    expect(await env.SCORES_BUCKET.head(failedKey)).not.toBeNull();
    expect(await env.SCORES_BUCKET.head(laterKey)).toBeNull();
    expect(await queued()).toEqual([{ id: "failed" }]);
    expect(JSON.stringify(log.mock.calls)).not.toContain(failedKey);

    deletion.mockRestore();
    await runScheduledCleanup();
    expect(await env.SCORES_BUCKET.head(failedKey)).toBeNull();
    expect(await queued()).toEqual([]);
  });

  it("continues score cleanup after rate-limit failure without affecting requests", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const prepare = env.DB.prepare.bind(env.DB);
    const queries: string[] = [];
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      queries.push(sql);
      if (sql.startsWith("DELETE FROM rate_limits")) throw new Error("private-database-detail");
      return prepare(sql);
    });
    const context = createExecutionContext();
    worker.scheduled(createScheduledController(), env, context);
    await expect(waitOnExecutionContext(context)).rejects.toThrow("rate_limit_cleanup_failed");
    expect(queries.some((sql) => sql.includes("SELECT id, object_key FROM score_object_deletions"))).toBe(true);
    expect((await worker.fetch(new Request("https://same-page.test/api/health"), env, createExecutionContext())).status).toBe(200);
    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  });
});
