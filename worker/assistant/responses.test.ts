import { env } from "cloudflare:workers";
import { expect, test, vi } from "vitest";
import { voiceTimeline, appendTurn, selection, type History } from "../../src/shared/score-assistant";
import { proseStream } from "./prose";
import { configurations, analyze } from "./responses";

test("assistant requires its own key, explicit enablement and provider selection", () => {
  const configured = {
    ...env,
    ASSISTANT_ENABLED: "1",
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
  expect(configurations(ready).map((c) => c.model)).toEqual(["gpt-6-luna"]);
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
    model: "gpt-6.1-terra",
    settle: vi.fn(),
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
    expect(body).not.toHaveProperty("max_output_tokens");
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
      usage: { input_tokens: 900, output_tokens: 101 },
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(output) }] }],
    });
  });
  try {
    expect(await send()).toEqual(answer);
    expect(config.spend).toHaveBeenCalledWith(40);
    expect(config.settle).toHaveBeenCalledExactlyOnceWith(20);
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
      { key: "test", model: "fixture" },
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

test("Whisper receives a base64 WAV with the original PCM bytes", async () => {
  const { wavAudio } = await import("./dictation");
  const wav = Uint8Array.fromBase64(wavAudio(Uint8Array.of(0, 128, 255, 127)));
  expect(new TextDecoder().decode(wav.subarray(8, 12))).toBe("WAVE");
  expect(new DataView(wav.buffer).getUint32(24, true)).toBe(16000);
  expect([...wav.subarray(44)]).toEqual([0, 128, 255, 127]);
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
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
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

test("Gemma streams UTF-8 prose before completion and pairs repeated voices only by part and staff", async () => {
  const { extract, parseScore } = await import("./passage");
  const parts = parseScore(
    new TextEncoder().encode(
      `<score-partwise><part-list><score-part id="A"><part-name>A</part-name></score-part><score-part id="B"><part-name>B</part-name></score-part></part-list>${["FE", "BC"].map((line, i) => `<part id="${i ? "B" : "A"}">${[...line].map((step, j) => `<measure number="${j + 1}"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><key><fifths>0</fifths></key></attributes><note><pitch><step>${step}</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice></note></measure>`).join("")}</part>`).join("")}</score-partwise>`,
    ),
  );
  const bars = ["1", "2"].map((n) => extract(parts, n)!);
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const run = vi
    .fn<(model: string, input: unknown) => Promise<typeof readable>>()
    .mockResolvedValue(readable);
  const chunks: string[] = [];
  const settle = vi.fn();
  const result = analyze(
    { model: "gemma", ai: { run } as unknown as Ai, settle, delta: (text) => chunks.push(text) },
    "试听第1到2小节",
    { source: "xml", bars },
    undefined,
    new AbortController().signal,
  );
  function frame(content: string, finish_reason: string | null = null) {
    return new TextEncoder().encode(
      "data: " + JSON.stringify({ choices: [{ delta: { content }, finish_reason }] }) + "\r\n\r\n",
    );
  }
  const bytes = frame("**听**@");
  const split = bytes.indexOf(0xe5) + 1;
  await writer.write(bytes.slice(0, split));
  await writer.write(bytes.slice(split));
  await writer.write(frame('@{"basis":"events",'));
  expect(chunks).toEqual(["**听**"]);
  const widgets = [{ type: "Movement" }, { type: "Voice", voice: "P2.1.1" }, { type: "Keyboard" }];
  await writer.write(frame('"widgets":' + JSON.stringify(widgets) + "}", "stop"));
  await writer.write(
    new TextEncoder().encode(
      'data: {"choices":[],"usage":{"prompt_tokens":800,"completion_tokens":200}}\n\n',
    ),
  );
  expect((await result).blocks).toEqual([{ type: "Text", text: "**听**" }, ...widgets]);
  expect(settle).toHaveBeenCalledExactlyOnceWith(1);
  expect(chunks).toEqual(["**听**"]);
  const input = run.mock.calls[0][1];
  expect(input).toMatchObject({ stream: true });
  expect(input).not.toHaveProperty("response_format");
  expect(JSON.stringify(input)).toContain("F4");
});

test("read_sources is executed once before streaming and PDF estimates cannot produce notes", async () => {
  const read = vi.fn(async () => [{ type: "input_text", text: "practice" }]);
  const run = vi
    .fn()
    .mockResolvedValueOnce({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            tool_calls: [
              {
                type: "function",
                id: "choice",
                function: { name: "read_sources", arguments: '{"refs":[1],"pdfPage":null}' },
              },
            ],
          },
        },
      ],
    })
    .mockResolvedValueOnce(
      new Response(
        "data: " +
          JSON.stringify({
            choices: [
              {
                delta: {
                  content: '练习 [1]@@{"basis":"visual","widgets":[{"type":"Keyboard"},{"type":"Practice"}]}',
                },
                finish_reason: "stop",
              },
            ],
          }) +
          "\n\n",
      ).body,
    );
  const result = await analyze(
    { model: "gemma", ai: { run } as unknown as Ai, delta: vi.fn() },
    "参照笔记",
    { source: "pdf", reason: "page" },
    "data:image/jpeg;base64,/9j/test",
    new AbortController().signal,
    { entries: [{ kind: "personal", name: "Notes" }], used: [], read },
  );
  expect(read).toHaveBeenCalledExactlyOnceWith([0]);
  expect(run.mock.calls[0][1]).toMatchObject({ stream: false, tool_choice: "required" });
  expect(run.mock.calls[1][1]).not.toHaveProperty("tools");
  expect(run.mock.calls[1][1].messages).toContainEqual({
    role: "tool",
    tool_call_id: "choice",
    content: "practice",
  });
  expect(result.blocks).toEqual([{ type: "Text", text: "练习 [1]" }, { type: "Practice" }]);
});

test("aborting an open stream cancels the reader without accepting a partial answer", async () => {
  const { consume } = await import("./stream");
  const abort = new AbortController();
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Listen@@{"}}]}\n\n'),
      );
    },
    cancel,
  });
  const delta = vi.fn(() => abort.abort());
  await expect(consume(stream, abort.signal, { source: "xml", delta }, "gemma")).rejects.toThrow();
  expect(delta).toHaveBeenCalledExactlyOnceWith("Listen");
  expect(cancel).toHaveBeenCalledTimes(1);
});

function frame(delta: unknown, finish_reason: string, usage?: unknown) {
  const frames: unknown[] = [{ choices: [{ index: 0, delta, finish_reason }] }];
  if (usage) frames.push({ choices: [] }, { response: "", usage });
  return new Response(
    frames.map((event) => "data: " + JSON.stringify(event) + "\n\n").join("") + "data: [DONE]\n\n",
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

test("closed inline Markdown streams immediately while a split tool fence stays hidden", () => {
  const chunks = ["开头。", "看`第 3 小节`。", "先读节奏。", "再核对声部。"];
  let shown = "";
  const prose = proseStream((part) => {
    shown += part;
  }, false);
  for (const [index, chunk] of chunks.entries()) {
    prose.push(chunk);
    expect(shown).toBe(chunks.slice(0, index + 1).join(""));
  }
  for (const chunk of ["`", "``js", 'on\n{"sur', 'face":{"components":[']) {
    prose.push(chunk);
    expect(shown).toBe(chunks.join(""));
  }
  expect(prose.flush()).toBe(true);
  expect(shown).toBe(chunks.join(""));
});

test("lesson keeps wire fragments out of streamed prose and distinguishes a real tool step", async () => {
  const { lesson } = await import("./lesson");
  const run = vi.fn(),
    trace = vi.fn(),
    step = vi.fn(),
    delta = vi.fn();
  const ask = (question: string) =>
    lesson(
      { model: "gemma", ai: { run } as unknown as Ai, trace, step, delta },
      question,
      [],
      1,
      1,
      undefined,
      { entries: [], used: [], read: async () => [] },
      undefined,
      new AbortController().signal,
      async () => {},
      undefined,
      false,
      true,
      true,
    );
  const intro = "**先单独唱旋律。**\n";
  const wire = '```json\n{"surface":{"components":[{"component":"Card","children":[';
  const chunks = [intro, ...wire].map(
    (content) => "data: " + JSON.stringify({ choices: [{ index: 0, delta: { content } }] }) + "\n\n",
  );
  run.mockResolvedValueOnce(
    new Response(chunks.join("") + (await frame({}, "length").text()), {
      headers: { "Content-Type": "text/event-stream" },
    }),
  );
  await expect(ask("多多介绍，希望看到内容丰富性")).rejects.toThrow("componentError");
  expect(delta.mock.calls.flat().join("")).toBe(intro);
  expect(step).toHaveBeenCalledWith({ finish: "length", toolStage: "none", suppressed: true });
  expect(run).toHaveBeenCalledTimes(1);
  expect(run.mock.calls[0][1].tool_choice).toBe("auto");

  const surface = {
    components: [
      { id: "root", component: "Card", child: "hint" },
      { id: "hint", component: "Text", text: "听低声部" },
    ],
  };
  run
    .mockResolvedValueOnce(
      frame(
        {
          tool_calls: [
            {
              index: 0,
              id: "t1",
              type: "function",
              function: { name: "show_components", arguments: JSON.stringify({ surface }) },
            },
          ],
        },
        "tool_calls",
      ),
    )
    .mockResolvedValueOnce(frame({ content: intro }, "stop"));
  expect((await ask("请演示不同的 A2UI 组件")).answer.surfaces).toEqual([surface]);
  expect(run.mock.calls[1][1].tool_choice).toBe("auto");
  expect(run.mock.calls[2][1].tool_choice).toBe("auto");
  expect(step).toHaveBeenCalledWith({ finish: "tool-calls", toolStage: "call", suppressed: false });

  const code = intro + '```json\n{"surface":{"components":[]}}\n```';
  run.mockResolvedValueOnce(frame({ content: code }, "stop"));
  expect((await ask("展示 A2UI 组件的 JSON 代码")).answer.blocks).toEqual([{ type: "Text", text: code }]);
  expect(run.mock.calls[3][1].tool_choice).toBe("auto");
  run.mockResolvedValueOnce(frame({ content: intro + 'show_components({"surface":' }, "stop"));
  expect(await ask("再说一点")).toMatchObject({
    componentError: true,
    answer: { blocks: [{ type: "Text", text: intro.trim() }] },
  });
  expect(delta.mock.calls.at(-1)).toEqual([intro]);
  for (const reason of ["length", "cancelled", "tool_calls"]) {
    run.mockResolvedValueOnce(frame({ content: intro }, reason));
    await expect(ask("什么是弱起？")).rejects.toThrow("incomplete");
  }
  const bad = { components: [{ id: "root", component: "Card", children: ["not_logged"] }] };
  run
    .mockResolvedValueOnce(
      frame(
        {
          tool_calls: [
            {
              index: 0,
              id: "bad",
              type: "function",
              function: {
                name: "show_components",
                arguments: JSON.stringify({ surface: bad }),
              },
            },
          ],
        },
        "tool_calls",
      ),
    )
    .mockResolvedValueOnce(frame({ content: intro }, "stop"));
  const partial = await ask("展示组件");
  expect(partial.componentError).toBe(true);
  expect(partial.answer.blocks).toEqual([{ type: "Text", text: intro.trim() }]);
  const feedback = run.mock.calls.at(-1)?.[1].messages.at(-1).content;
  expect(JSON.parse(feedback)).toMatchObject({
    surfaceAccepted: false,
    problem: { code: "schema", index: 0, field: "child", reason: "missing", component: "Card", required: ["child"] },
  });
  expect(trace).toHaveBeenCalledWith(expect.objectContaining({ issue: "schema", componentIndex: 0 }));
  expect(feedback + JSON.stringify(trace.mock.calls)).not.toContain("not_logged");
  expect(JSON.stringify(step.mock.calls)).not.toMatch(/components|旋律|低声部/);
});

test("lesson charges input text and the retrieved source, excluding SDK envelopes and escaping", async () => {
  const { lesson } = await import("./lesson");
  const settle = vi.fn();
  const spend = vi.fn<(points: number) => Promise<void>>().mockResolvedValue(undefined);
  const run = vi
    .fn()
    .mockResolvedValueOnce(
      frame(
        {
          tool_calls: [
            {
              index: 0,
              id: "source",
              type: "function",
              function: { name: "read_sources", arguments: '{"refs":[1]}' },
            },
          ],
        },
        "tool_calls",
      ),
    )
    .mockResolvedValueOnce(
      frame({ content: "回答".repeat(6500) }, "stop", {
        prompt_tokens: 2500,
        completion_tokens: 6500,
      }),
    );
  await lesson(
    { model: "gemma", ai: { run } as unknown as Ai, spend, settle },
    '听"'.repeat(400),
    [],
    1,
    1,
    undefined,
    {
      entries: [{ kind: "personal", name: "Notes" }],
      used: [],
      read: async () => [{ type: "input_text", text: "谱".repeat(500) }],
    },
    undefined,
    new AbortController().signal,
    async () => {},
  );
  expect(spend.mock.calls).toEqual([[1], [2]]);
  // The first step supplied no usage. Only the second reservation is replaced.
  expect(settle).toHaveBeenCalledExactlyOnceWith(9);
  expect(run.mock.calls[1][1]).not.toHaveProperty("max_tokens");
  expect(run.mock.calls[1][1]).not.toHaveProperty("max_completion_tokens");
});

test("SDK accepts a streamed read_sources call, validates the MXL events and needs no text footer", async () => {
  const { lesson } = await import("./lesson");
  const { zipSync, strToU8 } = await import("fflate");
  const { extract, parseScore, openScore } = await import("./passage");
  const xml = strToU8(
    '<score-partwise><part-list><score-part id="p"><part-name>P</part-name></score-part></part-list><part id="p"><measure number="1"><attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>',
  );
  const mxl = zipSync({
    "META-INF/container.xml": strToU8(
      '<container><rootfiles><rootfile full-path="score.xml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>',
    ),
    "score.xml": xml,
  });
  const parts = parseScore(mxl);
  expect(extract(parts, "1")).toEqual(extract(parseScore(xml), "1"));
  const args = {
    bars: ["opening"],
    widgets: ["Keyboard", "Movement", "Tabs"],
    voice: null,
    scorePage: null,
    steps: ["听"],
    refs: [],
    pdfPage: null,
  };
  const run = vi.fn();
  const select = (widgets: string[]) =>
    run
      .mockResolvedValueOnce(
        frame(
          {
            tool_calls: [
              {
                index: 0,
                id: "first",
                type: "function",
                function: { name: "read_sources", arguments: JSON.stringify({ ...args, widgets }) },
              },
            ],
          },
          "tool_calls",
        ),
      )
      .mockResolvedValueOnce(frame({ content: "听开头。" }, "stop"));
  const check = vi.fn(async () => {});
  const trace = vi.fn();
  const ask = () =>
    lesson(
      { model: "gemma", ai: { run } as unknown as Ai, delta: vi.fn(), trace },
      "展示 A2UI 组件，试听开头的和弦",
      [],
      1,
      2,
      {
        name: "test.mxl",
        read: async (ns, budget) => openScore(mxl)(ns, budget),
      },
      { entries: [], used: [], read: async () => [] },
      undefined,
      new AbortController().signal,
      check,
    );
  run.mockResolvedValueOnce(
    frame(
      {
        tool_calls: [
          {
            index: 0,
            id: "index",
            type: "function",
            function: { name: "read_musicxml", arguments: '{"indexOnly":true}' },
          },
        ],
      },
      "stop",
    ),
  );
  select(args.widgets);
  const result = await ask();
  expect(trace.mock.calls.map(([event]) => event)).toMatchObject([
    { name: "read_musicxml", indexOnly: true, outcome: "ok" },
    { name: "read_sources", measures: 1, accepted: ["Keyboard", "Tabs"], outcome: "ok" },
  ]);
  expect(JSON.stringify(trace.mock.calls)).not.toMatch(/C4|test.mxl|听|opening/);
  expect(check).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(run.mock.calls[0][1])).not.toMatch(/C4|image_url/);
  expect(JSON.stringify(run.mock.calls[1][1])).not.toContain("C4");
  expect(JSON.stringify(run.mock.calls[2][1])).toContain("C4");
  expect(result.answer.blocks.map((b) => b.type)).toEqual(["Text", "Keyboard", "Tabs"]);

  // The same request must not manufacture controls from keywords.
  select([]);
  expect((await ask()).answer.blocks).toEqual([{ type: "Text", text: "听开头。" }]);
  run.mockResolvedValueOnce(frame({ content: "只回答文字。" }, "stop"));
  expect((await ask()).answer.blocks).toEqual([{ type: "Text", text: "只回答文字。" }]);
  expect(run).toHaveBeenCalledTimes(6);
});

test("Voice waits for a qualified choice when Soprano and Alto both use voice 1", async () => {
  const { lesson } = await import("./lesson");
  const { openScore } = await import("./passage");
  const part = (id: string, step: string) => {
    const measure = (n: number) => `<measure number="${n}">
      <attributes><divisions>1</divisions></attributes>
      <note><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note>
    </measure>`;
    return `<part id="${id}">${measure(7)}${measure(8)}</part>`;
  };
  const read = openScore(
    new TextEncoder().encode(`<score-partwise><part-list>
    <score-part id="s"><part-name>Soprano</part-name></score-part>
    <score-part id="a"><part-name>Alto</part-name></score-part>
    </part-list>${part("s", "E")}${part("a", "C")}</score-partwise>`),
  );
  const run = vi.fn(async (_model, { messages }) => {
    const results = messages.filter((m: { role: string }) => m.role === "tool");
    const step = run.mock.calls.length - 1;
    if (step === 4 || step === 5) {
      // Both SDK rejection and an early reference error retire the previous excerpt.
      for (const result of step === 4 ? results.slice(-1) : results.slice(-4, -1)) {
        const feedback = JSON.parse(result.content);
        expect(feedback).toMatchObject({ problem: { code: "widget" }, positions: [[1, 2], [1, 2]] });
        expect(feedback.voiceChoices).toBeUndefined();
      }
    }
    if (step === 1) {
      expect(JSON.parse(results[0].content)).toMatchObject({
        readerComponents: [],
        problem: { code: "widget" },
        voiceChoices: expect.arrayContaining([
          { key: "P1.1.1", name: "Soprano" },
          { key: "P2.1.1", name: "Alto" },
        ]),
      });
    }
    const batch = [
      [{ name: "read_musicxml", arguments: '{"bars":[7,8],"widgets":["Voice"]}' }],
      [{ name: "show_components", arguments: '{"widgets":["Voice"],"voice":"P2.1.1"}' }],
      [{ name: "read_musicxml", arguments: '{"start":1,"count":2,"widgets":["Voice"],"voice":"Alto"}' }],
      [
        { name: "show_components", arguments: '{"widgets":["Voice"],"voice":"Soprano"}' },
        { name: "read_sources", arguments: '{"bars":"9"}' },
        { name: "show_components", arguments: '{"widgets":["Keyboard"]}' },
      ],
      [
        { name: "read_musicxml", arguments: '{"bars":[7]}' },
        { name: "read_sources", arguments: '{"refs":[99],"bars":[9]}' },
        { name: "show_components", arguments: '{"widgets":["Keyboard"]}' },
        { name: "read_musicxml", arguments: '{"bars":[9],"voice":"Soprano","widgets":["Voice","Movement"]}' },
        { name: "read_musicxml", arguments: '{"indexOnly":true,"widgets":["Keyboard"]}' },
        { name: "read_musicxml", arguments: '{"start":2,"count":1,"widgets":["Voice"],"voice":"Alto"}' },
      ],
    ][step];
    const tool_calls = batch?.map((fn, index) => ({ index, id: `c${step}_${index}`, type: "function", function: fn }));
    return frame(batch ? { tool_calls } : { content: "Alto" }, batch ? "tool_calls" : "stop");
  });
  const result = await lesson(
    { model: "gemma", ai: { run } as unknown as Ai },
    "试听 Alto 第7–8小节",
    [],
    1,
    1,
    { name: "duo.xml", read: async (q, budget) => read(q, budget) },
    { entries: [], used: [], read: async () => [] },
    undefined,
    new AbortController().signal,
    async () => {},
    undefined,
    false,
    true,
    true,
  );
  expect(result.componentError).toBeUndefined();
  expect(result.answer.blocks.slice(1)).toEqual(
    ["P2.1.1", "P1.1.1", "P2.1.1"].map((voice) => ({ type: "Voice", voice })),
  );
  expect(result.excerpts?.[1].map((b) => b.number)).toEqual(["7", "8"]);
  expect(result.excerpts?.[3]).toBeUndefined();
});

test("catalog readers can retry rejected surfaces and a late-entering line, never unrelated launchers", async () => {
  const { lesson } = await import("./lesson");
  const { openScore } = await import("./passage");
  const read = openScore(
    new TextEncoder()
      .encode(`<score-partwise><part-list><score-part id="s"><part-name>Soprano</part-name></score-part></part-list><part id="s">
    <measure number="1"><attributes><divisions>2</divisions></attributes>
    <note><rest/><duration>2</duration></note>
    <note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration></note>
    <note><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration></note>
    <note><rest/><duration>4</duration></note></measure></part></score-partwise>`),
  );
  const surface = { components: [{ id: "root", component: "Text", text: "先听", variant: "body" }] };
  const repeat = { surface: { components: [{ id: "root", component: "Text", variant: "body", text: "先听" }] } };
  const run = vi.fn();
  const show = { surface, widgets: ["Pitch", "Practice"] };
  const again = { start: 1, count: 1, widgets: ["Voice"] };
  const unavailable = {
    surface: { components: [{ id: "root", component: "AudioPlayer", url: "scoreAudio" }] },
  };
  const invalid = { surface: { components: [{ id: "root", component: "not_logged" }] } };
  const trace = vi.fn();
  for (const [i, batch] of [[again], [unavailable], [invalid], [again, show], [repeat]].entries()) {
    const tool_calls = batch.map((args, index) => ({
      index,
      id: `t${i}_${index}`,
      type: "function",
      function: {
        name: args === again ? "read_musicxml" : "show_components",
        arguments: JSON.stringify(args),
      },
    }));
    run.mockResolvedValueOnce(frame({ tool_calls }, "tool_calls"));
  }
  run.mockResolvedValueOnce(frame({ content: "先休止一拍。" }, "stop"));
  const check = vi.fn(async () => {});
  const result = await lesson(
    { model: "gemma", ai: { run } as unknown as Ai, trace },
    "试听第一小节",
    [],
    1,
    1,
    { name: "line.xml", read: async (q, budget) => read(q, budget) },
    { entries: [], used: [], read: async () => [] },
    undefined,
    new AbortController().signal,
    check,
    undefined,
    false,
    true,
  );
  expect(check).toHaveBeenCalledTimes(5);
  expect(trace.mock.calls.map(([event]) => event.name)).toEqual([
    "read_musicxml", "show_components", "invalid", "read_musicxml", "show_components", "show_components",
  ]);
  expect(JSON.stringify(trace.mock.calls)).not.toContain("not_logged");
  const display = run.mock.calls[0][1].tools.find(
    (t: { function: { name: string } }) => t.function.name === "show_components",
  );
  const guide = display.function.description;
  expect(guide).toContain("Card(child)");
  for (const name of ["Button", "TextField", "CheckBox", "ChoicePicker", "Slider", "DateTimeInput"])
    expect(guide).toMatch(new RegExp(name + "\\([^)]+\\)"));
  expect(guide).toContain("Button(child,action)");
  const { surface: catalogSurface } = await import("../../src/shared/assistant-catalog");
  expect(catalogSurface.safeParse(JSON.parse(guide.split("\n").at(-1)).surface).success).toBe(true);
  expect(result.answer.surfaces).toEqual([surface]);
  expect(result.componentError).toBeUndefined();
  expect(JSON.parse(run.mock.calls[2][1].messages.at(-1).content)).toMatchObject({
    problem: { code: "media" },
    readerComponents: [{ type: "Voice" }],
  });
  expect(result.answer.blocks).toEqual([
    { type: "Text", text: "先休止一拍。" },
    { type: "Voice", voice: "P1.1.1" },
  ]);
  if (result.info.source !== "xml") throw Error("missing XML");
  expect(voiceTimeline(result.info.bars, "P1.1.1", 120)).toEqual({
    duration: 2,
    notes: [
      { midi: 64, start: 0.5, end: 0.75 },
      { midi: 67, start: 0.75, end: 1 },
    ],
  });
  expect(result.info).toMatchObject({
    source: "xml",
    bars: [
      {
        position: 1,
        quarters: 4,
        notes: [
          { onset: 1, duration: 0.5 },
          { onset: 1.5, duration: 0.5 },
        ],
      },
    ],
  });
});

test("score notation prefers this version, excludes old PDFs and preserves ambiguous choices", async () => {
  const { notationOptions } = await import("./routes");
  const upload = { id: "upload", linked: null };
  const second = { id: "duo", linked: null };
  const older = { id: "earlier", linked: "v1" };
  const current = { id: "current", linked: "v2" };
  expect(notationOptions([older], "v2")).toEqual([]);
  expect(notationOptions([older, upload], "v2")).toEqual([upload]);
  expect(notationOptions([upload, older, second], "v2")).toEqual([upload, second]);
  expect(notationOptions([upload, older, second, current], "v2")).toEqual([current]);
});

test("daily token settlement refunds excess estimates, caps overages and isolates UTC windows", async () => {
  const { adjustCharge } = await import("./routes");
  const key = crypto.randomUUID();
  const charge = { points: 4, midnight: 100 };
  await env.DB.prepare("INSERT INTO rate_limits VALUES (?, 8, 100)").bind(key).run();
  expect(await adjustCharge(env.DB, key, 10, charge, 1)).toBe(5);
  expect(await adjustCharge(env.DB, key, 10, { points: 1, midnight: 100 }, 20)).toBe(10);
  expect(await adjustCharge(env.DB, key, 10, { ...charge, midnight: 99 }, 0)).toBeNull();
});
