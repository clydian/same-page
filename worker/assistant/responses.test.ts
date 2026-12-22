import { env } from "cloudflare:workers";
import { expect, test, vi } from "vitest";
import { appendTurn, selection, type History } from "../../src/shared/score-assistant";
import { configurations, analyze } from "./responses";

test("assistant requires its own key, explicit enablement and a positive limit", () => {
  const configured = {
    ...env,
    ASSISTANT_ENABLED: "1",
    ASSISTANT_DAILY_REQUESTS: "5",
    ASSISTANT_OPENAI: "1",
    TRANSCRIPTION_OPENAI_KEY: "test-transcription",
  };
  expect(configurations(configured)).toEqual([]);
  expect(
    configurations({
      ...configured,
      ASSISTANT_OPENAI_KEY: "test-transcription",
    }),
  ).toEqual([]);
  const ready = { ...configured, ASSISTANT_OPENAI_KEY: "test-assistant" };
  expect(configurations({ ...ready, ASSISTANT_OPENAI: "0" })).toEqual([]);
  expect(configurations({ ...ready, ASSISTANT_ENABLED: "0" })).toEqual([]);
  expect(configurations({ ...ready, ASSISTANT_DAILY_REQUESTS: "0" })).toEqual([]);
  expect(configurations(ready).map((c) => c.model)).toEqual(["gpt-6-luna", "gpt-6.1-terra"]);
  const options = configurations({
    ...ready,
    ASSISTANT_MODEL: "gpt-6-luna, gpt-6.1-terra,gpt-6.1-terra,gpt-other",
    ASSISTANT_COMPACTION: "1",
  });
  expect(options.map(({ model, compact }) => [model, compact])).toEqual([
    ["gpt-6-luna", true],
    ["gpt-6.1-terra", false],
  ]);
});

test("image analysis sends only the crop and question, rejects invented playback and arbitrary actions", async () => {
  const config = {
    key: "test",
    daily: 1,
    model: "gpt-6.1-terra",
    spend: vi.fn<(points: number) => Promise<void>>().mockResolvedValue(undefined),
  };
  const image = "data:image/jpeg;base64,/9j/test";
  const answer = {
    basis: "visual",
    blocks: [{ type: "Text", text: "Check the clef before identifying these two notes." }],
  };
  const send = () =>
    analyze(config, "What chord?", { source: "pdf", reason: "absent" }, image, new AbortController().signal);
  let output: unknown = answer;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe("https://api.openai.com/v1/responses");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      model: "gpt-6.1-terra",
      reasoning: { effort: "low" },
      store: false,
      tools: [],
      text: { format: { strict: true } },
    });
    expect(body.input).toEqual([
      {
        role: "user",
        content: [
          { type: "input_text", text: "What chord?" },
          { type: "input_image", image_url: image, detail: "high" },
        ],
      },
    ]);
    return Response.json({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(output) }] }],
    });
  });
  try {
    expect(await send()).toEqual(answer);
    expect(config.spend).toHaveBeenCalledWith(40);
    output = { ...answer, blocks: [...answer.blocks, { type: "Keyboard" }] };
    await expect(send()).rejects.toThrow("image_capability");
    output = { ...answer, action: "open" };
    await expect(send()).rejects.toThrow();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("oversized requests stop before authentication or model access", async () => {
  const { assistantRoutes } = await import("./routes");
  const response = await assistantRoutes.request(
    "/choirs/a/scores/b/assistant",
    {
      method: "POST",
      body: "x".repeat(605000),
    },
    env,
  );
  expect(response.status).toBe(413);
});

test("read_sources rejects unlisted references before reading and closes tools after one read", async () => {
  const read = vi.fn(async () => [{ type: "input_text", text: "slow practice" }]);
  const reading = { entries: [{ kind: "personal", name: "Practice" }], read, used: [] };
  const send = () =>
    analyze(
      { key: "test", daily: 2, model: "fixture" },
      "How?",
      { source: "materials" },
      undefined,
      new AbortController().signal,
      reading,
    );
  let refs = [2];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (body.tools.length) {
      expect(body.input[0].content).toHaveLength(2);
      expect(JSON.stringify(body.input)).not.toContain("slow practice");
      return Response.json({
        status: "completed",
        output: [
          {
            type: "function_call",
            name: "read_sources",
            call_id: "call_1",
            arguments: JSON.stringify({ refs, pdfPage: null }),
          },
        ],
      });
    }
    expect(body.tools).toEqual([]);
    expect(body.input[2]).toEqual({
      type: "function_call_output",
      call_id: "call_1",
      output: [{ type: "input_text", text: "slow practice" }],
    });
    const answer = {
      basis: "materials",
      blocks: [{ type: "Text", text: "Start slowly [1]" }],
    };
    return Response.json({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(answer) }] }],
    });
  });
  try {
    await expect(send()).rejects.toThrow("invalid source");
    expect(read).not.toHaveBeenCalled();
    refs = [1];
    expect((await send()).basis).toBe("materials");
    expect(read).toHaveBeenCalledWith([0]);
    expect(reading.used).toEqual([0]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("dictation stays off without its own switch and caps untrusted audio at 60 seconds", async () => {
  const { dictationRoutes } = await import("./dictation");
  const path = "/choirs/a/scores/b/assistant/dictate";
  const send = (bytes: number) =>
    dictationRoutes.request(path, { method: "POST", body: new Uint8Array(bytes) }, env);
  expect((await send(8000)).status).toBe(503);
  expect((await send(1920000)).status).toBe(503);
  expect((await send(1920001)).status).toBe(413);
});

test("Gemma runs without an OpenAI key and cannot call tools outside the reader", async () => {
  const run = vi.fn(async () => ({
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          tool_calls: [
            {
              type: "function",
              id: "call_1",
              function: { name: "other_tool", arguments: '{"refs":[1],"pdfPage":null}' },
            },
          ],
        },
      },
    ],
  }));
  const configured = {
    ...env,
    ASSISTANT_ENABLED: "1",
    ASSISTANT_DAILY_REQUESTS: "2",
    ASSISTANT_GEMMA: "1",
    ASSISTANT_OPENAI_KEY: "unused-test-key",
    AI: { run } as unknown as Ai,
  };
  expect(configurations({ ...configured, AI: undefined })).toEqual([]);
  expect(configurations(configured)).toHaveLength(1);
  const config = configurations(configured)[0]!;
  const read = vi.fn();
  await expect(
    analyze(config, "Notes?", { source: "materials" }, undefined, new AbortController().signal, {
      entries: [{ kind: "personal", name: "Notes" }],
      read,
      used: [],
    }),
  ).rejects.toThrow();
  expect(run).toHaveBeenCalledWith(
    "@cf/google/gemma-4-26b-a4b-it",
    expect.objectContaining({ tool_choice: "required" }),
  );
  expect(read).not.toHaveBeenCalled();
});

test("follow-ups append a stable prefix and reduce long histories in batches", () => {
  let history: History = [];
  const answer = {
    blocks: [
      { type: "Heading" as const, text: "G7 → C" },
      { type: "Movement" as const },
      { type: "Text" as const, text: "B3 → C4" },
    ],
    basis: "events" as const,
  };
  for (let i = 0; i < 5; i++) history = appendTurn(history, "Bar " + i, answer);
  const prefix = history;
  history = appendTurn(history, "Next?", answer);
  expect(history.slice(0, -1)).toEqual(prefix);
  for (let i = 0; i < 60; i++) history = appendTurn(history, String(i) + "?".repeat(350), answer);
  expect(history[0].question).toBe("Bar 0");
  expect(history.at(-1)?.question).toMatch(/^59/);
  expect(history.length).toBeLessThan(66);
  expect(selection.safeParse({ page: 1, version: "v", history }).success).toBe(true);
});
