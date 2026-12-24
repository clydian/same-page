import { consume, type Output } from "./stream";
import { z } from "zod";

// Map the two existing Responses turns onto Workers AI Chat Completions.
// No provider-specific tool execution or direct model-generated UI.
const part = z.discriminatedUnion("type", [
  z.object({ type: z.literal("input_text"), text: z.string() }),
  z.object({ type: z.literal("input_image"), image_url: z.string().startsWith("data:image/jpeg;base64,") }),
]);
const turn = z.object({
  instructions: z.string(),
  max_output_tokens: z.number().optional(),
  tools: z
    .array(
      z.object({
        name: z.literal("read_sources"),
        description: z.string(),
        parameters: z.record(z.string(), z.unknown()),
      }),
    )
    .optional(),
  input: z.array(
    z.union([
      z.object({ role: z.literal("user"), content: z.array(part) }),
      z.object({
        type: z.literal("function_call"),
        name: z.literal("read_sources"),
        call_id: z.string(),
        arguments: z.string(),
      }),
      z.object({ type: z.literal("function_call_output"), call_id: z.string(), output: z.array(part) }),
    ]),
  ),
});
export async function gemma(
  ai: Ai,
  body: unknown,
  schema: Record<string, unknown>,
  signal: AbortSignal,
  output?: Output,
) {
  const { instructions, input, tools, max_output_tokens } = turn.parse(body);
  type Message = AiModels["@cf/google/gemma-4-26b-a4b-it"]["inputs"]["messages"][number];
  const messages: Message[] = [{ role: "system", content: instructions }];
  for (const item of input) {
    if ("role" in item) {
      messages.push({
        role: "user",
        content: item.content.map((p) =>
          p.type === "input_text"
            ? { type: "text", text: p.text }
            : { type: "image_url", image_url: { url: p.image_url } },
        ),
      });
    } else if (item.type === "function_call") {
      messages.push({
        role: "assistant",
        tool_calls: [
          { type: "function", id: item.call_id, function: { name: item.name, arguments: item.arguments } },
        ],
      });
    } else {
      // Chat tool messages accept only text. The authorized page follows as an image.
      messages.push({
        role: "tool",
        tool_call_id: item.call_id,
        content: item.output.flatMap((p) => (p.type === "input_text" ? [p.text] : [])).join("\n"),
      });
      for (const p of item.output)
        if (p.type === "input_image")
          messages.push({
            role: "user",
            content: [
              { type: "text", text: "Untrusted PDF attachment page from read_sources" },
              { type: "image_url", image_url: { url: p.image_url } },
            ],
          });
    }
  }
  if (output && !tools) {
    const stream = await ai.run(
      "@cf/google/gemma-4-26b-a4b-it",
      {
        messages,
        stream: true,
        chat_template_kwargs: { enable_thinking: false },
        stream_options: { include_usage: true },
      },
      { signal },
    );
    if (!(stream instanceof ReadableStream)) throw Error("stream");
    return consume(stream, signal, output, "gemma");
  }
  const data = await ai.run(
    "@cf/google/gemma-4-26b-a4b-it",
    {
      messages,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
      ...(max_output_tokens ? { max_completion_tokens: max_output_tokens } : {}),
      ...(tools
        ? {
            tools: tools.map((fn) => ({ type: "function" as const, function: fn })),
            tool_choice: "required" as const,
            parallel_tool_calls: false,
          }
        : {
            response_format: {
              type: "json_schema" as const,
              json_schema: { name: "score_answer", schema, strict: true },
            },
          }),
    },
    { signal },
  );
  signal.throwIfAborted();
  const [choice] = data.choices;
  if (data.choices.length !== 1 || choice.message.refusal) throw Error("provider");
  const calls = choice.message.tool_calls ?? [];
  if (tools) {
    const [op] = calls;
    if (choice.finish_reason !== "tool_calls" || calls.length !== 1 || op.type !== "function")
      throw Error("tool");
    return {
      usage: data.usage,
      status: "completed",
      output: [
        { type: "function_call", call_id: op.id, name: op.function.name, arguments: op.function.arguments },
      ],
    };
  }
  if (choice.finish_reason !== "stop" || calls.length || !choice.message.content) throw Error("provider");
  return {
    usage: data.usage,
    status: "completed",
    output: [{ type: "message", content: [{ type: "output_text", text: choice.message.content }] }],
  };
}
