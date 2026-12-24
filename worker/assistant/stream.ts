import { createParser } from "eventsource-parser";
import { z } from "zod";
import { answer, answerBuffer, type Evidence } from "../../src/shared/score-assistant";

export type Output = { source: Evidence["source"]; delta: (text: string) => void };

const footer = z.strictObject({
  basis: answer.shape.basis,
  widgets: z.array(answer.shape.blocks.element).max(5),
});

// Only ordinary text crosses the streaming boundary. Keep a split delimiter and
// all metadata private until the provider explicitly completes the answer.
export async function consume(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  out: Output,
  provider: "gemma" | "responses",
) {
  let raw = "",
    sent = 0,
    complete = false;
  let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
  let doneMarker = false;
  let completed: Record<string, unknown> | undefined;
  const parser = createParser({
    maxBufferSize: answerBuffer,
    onEvent({ data }) {
      if (data === "[DONE]") {
        doneMarker = true;
        return;
      }
      if (complete && provider === "responses") return;
      const event = JSON.parse(data);
      if (event.error || event.type === "error") throw Error("provider");
      let delta;
      if (provider === "responses") {
        if (event.type === "response.completed") {
          completed = event.response;
          complete = event.response.status === "completed";
          return;
        }
        if (event.type !== "response.output_text.delta") return;
        delta = event.delta;
      } else {
        // Workers AI also sends per-delta counts. Only the trailing summary is cumulative.
        if (event.choices?.length === 0 || event.response === "") {
          if (event.usage) usage = event.usage;
          return;
        }
        if (complete) return;
        const [choice] = event.choices;
        if (event.choices.length !== 1 || choice.delta?.refusal || choice.delta?.tool_calls?.length)
          throw Error("provider");
        if (choice.finish_reason && choice.finish_reason !== "stop") throw Error("incomplete");
        delta = choice.delta?.content;
        complete = choice.finish_reason === "stop";
      }
      if (!delta) return;
      if (typeof delta !== "string" || raw.length + delta.length > answerBuffer) throw Error("length");
      raw += delta;
      const marker = raw.indexOf("@@");
      const end = marker >= 0 ? marker : raw.length - Number(raw.endsWith("@"));
      if (end > sent) out.delta(raw.slice(sent, end));
      sent = end;
    },
  });
  const reader = stream.getReader();
  const cancel = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const decoder = new TextDecoder();
    // Chat Completions may deliver usage in a separate frame after stop.
    while (!complete || (provider === "gemma" && !usage && !doneMarker)) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) {
        if (!complete) throw Error("incomplete");
        break;
      }
      parser.feed(decoder.decode(value, { stream: true }));
    }
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
  const marker = raw.indexOf("@@");
  const text = marker < 0 ? raw : raw.slice(0, marker);
  let extra;
  try {
    if (marker >= 0) extra = footer.parse(JSON.parse(raw.slice(marker + 2)));
  } catch {
    // A malformed optional footer must never introduce actions or discard prose.
  }
  const fallback = out.source === "xml" ? "events" : out.source === "pdf" ? "visual" : "insufficient";
  const basis =
    extra?.basis === "events" && out.source !== "xml" ? "insufficient" : (extra?.basis ?? fallback);
  const widgets =
    extra?.widgets.filter(
      (b) =>
        !("text" in b) &&
        (b.type === "Practice" || b.type === "Pitch" || (out.source === "xml" && basis === "events")),
    ) ?? [];
  const result = answer.parse({ basis, blocks: [{ type: "Text", text }, ...widgets] });
  return {
    usage,
    ...completed,
    status: "completed",
    output: [
      ...z
        .array(z.object({ type: z.string() }).passthrough())
        .parse(completed?.output ?? [])
        .filter((o) => o.type === "compaction"),
      { type: "message", content: [{ type: "output_text", text: JSON.stringify(result) }] },
    ],
  };
}
