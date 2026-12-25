import { surfaces } from "./assistant-catalog";
import { z } from "zod";

export const assistantStreamMs = 90_000;
export const questionLimit = 2000;
export const dictationSeconds = 60;
export const measureNumber = z.string().regex(/^[\w.-]{1,12}$/);
const jpeg = z.string().max(600000).startsWith("data:image/jpeg;base64,/9j/");
const ref = z.strictObject({
  id: z.string().min(1).max(128),
  revision: z.number().int().nonnegative(),
  kind: z.enum(["personal", "shared", "markdown", "pdf"]),
});
export const material = ref.extend({ name: z.string().max(256) });
export type Material = z.infer<typeof material>;
export const choice = ref.extend({
  page: z.number().int().min(1).max(10000).optional(),
  image: jpeg.optional(),
});
export type Choice = z.infer<typeof choice>;
export const componentNames = ["Tabs", "Keyboard", "Movement", "Voice", "Pitch", "Practice"] as const;
export const scoreQuery = z.object({
  start: z.number().int().positive().optional(),
  end: z.number().int().positive().optional(),
  count: z.number().int().positive().optional(),
  bars: z.array(measureNumber).optional(),
  indexOnly: z.boolean().optional(),
});
export type ScoreQuery = z.infer<typeof scoreQuery>;
const rangeControls = {
  voices: z.array(z.string().max(26)).max(6),
  widgets: z.array(z.enum(componentNames)).max(6),
};
export const sourceCall = z.strictObject({
  earlier: z.array(z.strictObject({ query: scoreQuery, ...rangeControls })).max(12).optional(),
  surfaces,
  query: scoreQuery.optional(),
  round: z.number().int().min(1).max(5).optional(),
  scorePage: z.number().int().positive().max(10000).nullable().optional(),
  voices: rangeControls.voices.optional(),
  widgets: rangeControls.widgets.optional(),
  steps: z.array(z.string().trim().min(1).max(100)).max(4).optional(),
  bars: scoreQuery.shape.bars,
  voice: z.string().max(26).nullable().optional(),
  call_id: z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/),
  refs: z.array(z.number().int().min(1).max(100)).max(3),
  pdfPage: z.number().int().min(1).max(10000).nullable(),
});
export type SourceCall = z.infer<typeof sourceCall>;
export const openAIModels = {
  "gpt-6-luna": "GPT-6 Luna",
  "gpt-6.1-terra": "GPT-6.1 Terra",
};
export const gemmaModel = "@cf/google/gemma-4-26b-a4b-it";
export const assistantModels = { [gemmaModel]: "Gemma 4", ...openAIModels };
export type AssistantModel = keyof typeof assistantModels;
const model = z.enum(Object.keys(assistantModels) as AssistantModel[]);
export function pointMultiplier(id: string) {
  return id === "gpt-6.1-terra" ? 10 : 1;
}
// Conversation text has its own budget. Never replay raw files or tool outputs.
const turn = z.strictObject({
  question: z.string().min(1).max(400),
  summary: z.string().min(1).max(800),
});
// Bound buffering of untrusted responses independently of the history sent back to the model.
export const answerBuffer = 262144;
const textBudget = 12000;
const history = z.array(turn).refine((items) => JSON.stringify(items).length <= textBudget);
export type History = z.infer<typeof history>;

export function appendTurn(previous: History, question: string, answer: Answer): History {
  const summary = answer.blocks
    .flatMap((b) => ("text" in b ? [b.text] : []))
    .join(" · ")
    .slice(0, 800);
  const turns = [...previous, { question: question.slice(0, 400), summary }];
  if (JSON.stringify(turns).length <= textBudget) return turns;
  // Compress in batches so the prefix stays stable between reductions.
  let size = 0,
    start = turns.length;
  while (start) {
    const next = size + JSON.stringify(turns[start - 1]).length + 1;
    if (next > textBudget / 2) break;
    size = next;
    start--;
  }
  const earlier = turns.slice(0, start);
  const excerpt = earlier
    .slice(1)
    .map((t) => t.question.slice(0, 60) + " → " + t.summary.split(" · ")[0].slice(0, 42))
    .join(" / ");
  const recap = {
    question: turns[0].question.slice(0, 200),
    summary: turns[0].summary.slice(0, 120) + " … " + excerpt.slice(-500),
  };
  return [recap, ...turns.slice(start)];
}

export const compactItem = z.object({
  type: z.literal("compaction"),
  id: z.string().min(1).max(160).optional(),
  encrypted_content: z.string().min(1).max(64000),
});
const checkpoint = z.strictObject({ item: compactItem, signature: z.string().length(43) });
export type Checkpoint = z.infer<typeof checkpoint>;
export const selection = z.strictObject({
  catalog: z.literal(1).optional(),
  protocol: z.union([z.literal(2), z.literal(3)]).optional(),
  // null opts into the file picker with no explicit choice. Older readers use a strict probe schema.
  notationId: z.string().min(1).max(128).nullable().optional(),
  context: z.string().length(43).optional(),
  model: model.optional(),
  quality: z.literal(true).optional(),
  history: history.optional(),
  checkpoint: checkpoint.optional(),
  region: z.literal(true).optional(),
  version: z.string().min(1).max(80),
  page: z.number().int().positive().max(10000),
  measures: z.array(measureNumber).min(1).max(2).optional(),
  question: z.string().trim().min(1).max(questionLimit).optional(),
  image: jpeg.optional(),
  materials: z.array(choice).max(100).optional(),
  call: sourceCall.optional(),
  ticket: z.string().length(43).optional(),
});
const tone = z.strictObject({
  part: z.string().regex(/^P[0-9]{1,3}$/),
  voice: z.string().regex(/^[\w.-]{1,16}$/),
  staff: z.string().regex(/^\d{1,3}$/),
  name: z.string().regex(/^[A-G][♭♯]{0,2}[0-8]$/),
  midi: z.number().int().min(21).max(108),
  tied: z.literal(true).optional(),
  onset: z.number().nonnegative().max(100000),
  duration: z.number().positive().max(100000),
});
export const passage = z.strictObject({
  quarters: z.number().positive().max(100000).optional(),
  position: z.number().int().positive().optional(),
  number: z.union([measureNumber, z.string().regex(/^#\d+$/)]),
  meter: z
    .string()
    .regex(/^\d{1,2}\/\d{1,2}$/)
    .nullable(),
  fifths: z.number().int().min(-7).max(7).nullable(),
  divisions: z.number().int().positive().max(10000),
  notes: z.array(tone),
});
export const evidence = z.discriminatedUnion("source", [
  z.strictObject({ source: z.literal("xml"), bars: z.array(passage).min(1) }),
  z.strictObject({ source: z.literal("pdf"), reason: z.enum(["absent", "parse", "region", "page"]) }),
  z.strictObject({ source: z.literal("materials") }),
]);
export type Bars = z.infer<typeof passage>[];
export const pointBalance = z.strictObject({
  remaining: z.number().int().nonnegative(),
  total: z.number().int().positive(),
});
const features = {
  quality: z.literal(true).optional(),
  vault: z.string().length(43).optional(),
  proof: z.string().length(43).optional(),
  notation: z
    .enum(["linked", "standalone", "ambiguous", "unsupported", "oversized", "outdated", "absent"])
    .optional(),
  audioFiles: z
    .array(z.strictObject({ id: z.uuid(), revision: z.number().int().positive(), name: z.string().max(255) }))
    .max(100)
    .optional(),
  notationFiles: z
    .array(z.strictObject({ id: z.string(), name: z.string() }))
    .max(100)
    .optional(),
  context: z.string().length(43).optional(),
  quota: pointBalance.optional(),
  materials: z.array(material),
  dictation: z.boolean().optional(),
  models: z.array(model).min(1),
};
export const probe = z
  .strictObject({ source: z.literal("xml"), ...features })
  .or(evidence.options[1].extend(features));
export type Evidence = z.infer<typeof evidence>;

// Legacy readers share the Markdown and score-specific blocks.
const block = z.union([
  z.strictObject({
    type: z.enum(["Text", "Heading"]),
    text: z.string().trim().min(1).max(answerBuffer),
  }),
  z.strictObject({ type: z.enum(["Movement", "Keyboard", "Pitch", "Practice"]) }),
  z.strictObject({ type: z.literal("Tabs"), steps: z.array(z.string().trim().min(1).max(100)).max(4) }),
  z.strictObject({ type: z.literal("Voice"), voice: z.string().regex(/^[\w.-]{1,26}$/) }),
]);
export type Widget = Exclude<z.infer<typeof block>["type"], "Text" | "Heading" | "Tabs">;
export const answer = z.strictObject({
  surfaces,
  parts: z.record(z.string().regex(/^P[0-9]{1,3}$/), z.string().max(80)).optional(),
  basis: z.enum(["events", "visual", "insufficient", "materials"]),
  blocks: z.array(block).min(1).max(24),
});
export type Answer = z.infer<typeof answer>;

export const reply = z.strictObject({
  componentError: z.literal(true).optional(),
  excerpts: z.record(z.string().regex(/^\d+$/), z.array(passage).min(1)).optional(),
  checkpoint: checkpoint.optional(),
  quota: pointBalance.optional(),
  answer,
  info: evidence,
  scorePage: z.number().int().positive().optional(),
  scoreIssue: z.enum(["invalid", "parse"]).optional(),
  used: z.array(z.number().int().min(0).max(99)).max(3),
});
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
    .tuple([z.object({ type: z.literal("output_text"), text: z.string().max(answerBuffer) })])
    .parse(messages[0].content);
  const result = answer.parse(JSON.parse(block.text));
  if (source !== "xml" && result.basis === "events") throw Error("source");

  if (!result.blocks.some((b) => "text" in b)) throw Error("empty answer");
  if (source !== "xml" && result.blocks.some((b) => ["Keyboard", "Movement", "Voice"].includes(b.type)))
    throw Error("image_capability");
  return result;
}

export function voiceKey(note: Bars[number]["notes"][number]) {
  return [note.part, note.staff, note.voice].join(".");
}

export function firstAttacks(bars: Bars) {
  return bars.map((bar) => ({
    ...bar,
    notes: bar.notes.filter((note) => note.onset === bar.notes[0]?.onset),
  }));
}

// Merge MusicXML tie continuations only when the preceding pitch actually
// reaches this onset. A clip may start in the middle of a tie.
export function voiceTimeline(bars: Bars, key: string, bpm: number) {
  const notes: { midi: number; start: number; end: number }[] = [];
  const last = new Map<number, (typeof notes)[number]>();
  let offset = 0;
  const scale = 60 / bpm;
  for (const bar of bars) {
    for (const n of bar.notes) {
      if (voiceKey(n) !== key) continue;
      const start = (offset + n.onset) * scale;
      const end = (offset + n.onset + n.duration) * scale;
      const previous = last.get(n.midi);
      if (n.tied && previous && Math.abs(previous.end - start) < 1e-6) previous.end = end;
      else {
        const event = { start, end, midi: n.midi };
        last.set(n.midi, event);
        notes.push(event);
      }
    }
    // Older saved answers lack trailing rest metadata.
    offset += bar.quarters ?? Math.max(0, ...bar.notes.map((n) => n.onset + n.duration));
  }
  return { notes, duration: offset * scale };
}
