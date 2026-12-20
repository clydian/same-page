import { z } from "zod";

export const measureNumber = z.string().regex(/^[\w.-]{1,12}$/);
export const selection = z.strictObject({
  version: z.string().min(1).max(80),
  page: z.number().int().positive().max(10000),
  measures: z.array(measureNumber).min(1).max(2).optional(),
  question: z.string().trim().min(1).max(400).optional(),
  image: z.string().max(600000).startsWith("data:image/jpeg;base64,/9j/").optional(),
});
const tone = z.strictObject({
  part: z.string().regex(/^P[0-9]{1,3}$/),
  voice: z.string().regex(/^[\w.-]{1,16}$/),
  staff: z.string().regex(/^\d{1,3}$/),
  name: z.string().regex(/^[A-G][♭♯]{0,2}[0-8]$/),
  midi: z.number().int().min(21).max(108),
  onset: z.number().nonnegative().max(100000),
  duration: z.number().positive().max(100000),
});
export const passage = z.strictObject({
  number: measureNumber,
  meter: z.string().regex(/^\d{1,2}\/\d{1,2}$/),
  fifths: z.number().int().min(-7).max(7),
  divisions: z.number().int().positive().max(10000),
  notes: z.array(tone).max(48),
});
export const evidence = z.discriminatedUnion("source", [
  z.strictObject({ source: z.literal("xml"), bars: z.array(passage).min(1).max(2) }),
  z.strictObject({ source: z.literal("pdf"), reason: z.enum(["absent", "parse"]) }),
]);
export type Bars = z.infer<typeof passage>[];
export const probe = z.strictObject({ source: z.literal("xml") }).or(evidence.options[1]);
export type Evidence = z.infer<typeof evidence>;

// Only plain text and a bounded list of observations. All controls, notes and
// locations are owned by the reader, never supplied by the response.
const plain = (length: number) =>
  z
    .string()
    .min(1)
    .max(length)
    .regex(/^[^<>\r\n]+$/);
export const widget = z.enum(["Summary", "Findings", "Movement", "Keyboard", "Voice", "Pitch", "Practice"]);
export type Widget = z.infer<typeof widget>;
export const answer = z.strictObject({
  blocks: z.array(widget).min(1).max(6),
  voice: z
    .string()
    .regex(/^[1-9][0-9]?$/)
    .nullable(),
  basis: z.enum(["events", "visual", "insufficient"]),
  headline: plain(42),
  explanation: plain(160),
  evidence: z
    .array(z.strictObject({ label: plain(16), detail: plain(90) }))
    .min(1)
    .max(4),
});
export type Answer = z.infer<typeof answer>;

export const reply = z.strictObject({ answer, info: evidence });
export function decodeResponse(response: unknown, source: Evidence["source"]): Answer {
  const envelope = z
    .object({
      status: z.literal("completed"),
      output: z.array(z.object({ type: z.string() }).passthrough()).max(8),
    })
    .parse(response);
  const messages = envelope.output.filter((o) => o.type === "message");
  if (messages.length !== 1) throw Error("message");
  const [block] = z
    .tuple([z.object({ type: z.literal("output_text"), text: z.string().max(2048) })])
    .parse(messages[0].content);
  const result = answer.parse(JSON.parse(block.text));
  if ((source === "xml") !== (result.basis === "events")) throw Error("source");
  const { blocks, voice } = result;
  if (blocks[0] !== "Summary" || new Set(blocks).size !== blocks.length) throw Error("layout");
  if (source === "pdf" && blocks.some((b) => b !== "Summary" && b !== "Findings"))
    throw Error("image_capability");
  if (
    blocks.includes("Voice") !== (voice !== null) ||
    (blocks.includes("Keyboard") && blocks.includes("Voice"))
  )
    throw Error("voice");
  return result;
}
