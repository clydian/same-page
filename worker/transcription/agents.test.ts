import { env } from "cloudflare:workers";
import { afterEach, expect, test, vi } from "vitest";
import { closeSession, readSession, startSession } from "./agents";

afterEach(() => { vi.unstubAllGlobals(); });

async function reserve(id: string, user: string) {
  await env.DB.prepare(`INSERT INTO transcription_jobs
    (id,user_id,choir_id,membership_id,membership_revision,state,deadline_at,expires_at,
    started_at,payer,pages,model,effort) VALUES(?,?,'drive','m',1,'running',2,3,1,'drive',2,'test','low')`)
    .bind(id, user).run();
}

test("shared credit reservations are atomic and a cancelled job releases only once", async () => {
  await env.DB.prepare("INSERT INTO credit_entries VALUES('drive','drive','seed','grant',2,0)").run();
  await reserve("first", "a");
  await expect(reserve("second", "b")).rejects.toThrow(/insufficient_credits/);
  expect(await env.DB.prepare("SELECT count(*) FROM transcription_usage").first("count(*)")).toBe(1);
  await env.DB.prepare("UPDATE transcription_jobs SET state='cancelled'").run();
  await env.DB.prepare("UPDATE transcription_jobs SET state='expired'").run();
  await reserve("second", "b");
  expect(await env.DB.prepare("SELECT sum(delta) AS balance FROM credit_entries").first("balance")).toBe(0);
  expect(await env.DB.prepare("SELECT outcome FROM transcription_usage WHERE job_id='first'").first("outcome")).toBe("cancelled");
});

test("one hosted attempt records cumulative usage once and fetches only its completed turn", async () => {
  const worker = { ...env, DB: env.DB, TRANSCRIPTION_OPENAI_KEY: "fixture" };
  await env.DB.prepare("INSERT INTO credit_entries VALUES('drive','drive','other','grant',2,0)").run();
  await reserve("job", "other");
  const xml = '<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><note><rest/><duration>1</duration></note></measure></part></score-partwise>';
  const root = "https://api.openai.com/v1/agents/sessions";
  const session = "sess_attempt";
  const path = root + "/" + session;
  const calls: string[] = [];
  const files = [{ id: "artifact", path: "/workspace/outputs/result.musicxml", turn_id: "t" }];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push(init.method + " " + url);
    if (init.method === "DELETE") return Response.json({});
    if (url === root) {
      expect(JSON.parse(String(init.body))).toMatchObject({
        agent: { model: "gpt-6.3-astra", reasoning: { effort: "low" } }, spend_control: { limit: 200 },
      });
      return Response.json({ id: session });
    }
    if (url === path) return Response.json({ status: "idle", usage: {
      input_tokens: 100, input_tokens_details: { cached_tokens: 50 },
      output_tokens: 20, output_tokens_details: { reasoning_tokens: 3 },
    }, spend_control: { consumed: 19 } });
    if (url === path + "/turns?limit=1") return Response.json({ data: [{ id: "t", status: "completed" }] });
    if (url === path + "/artifacts") return Response.json({ data: files });
    if (url === path + "/artifacts/artifact/content") return new Response(xml);
    throw new Error("unexpected request");
  });
  expect(await startSession(worker, new ArrayBuffer(1), 2)).toBe(session);
  expect(await readSession(worker, "job", session)).toBe(xml);
  await closeSession(worker, "job", session, false);
  expect(calls.slice(-2)).toEqual(["DELETE " + path + "/artifacts/artifact", "DELETE " + path]);
  expect(await env.DB.prepare("SELECT * FROM transcription_usage WHERE job_id='job'").first()).toMatchObject({
    input_tokens: 100, cached_input_tokens: 50, output_tokens: 20, reasoning_tokens: 3, recorded_cents: 19,
  });
});
