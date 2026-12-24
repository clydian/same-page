import { z } from "zod";
import { assistantModels, componentNames, questionLimit } from "./score-assistant";

const count = z.int().nonnegative().max(1_000_000);
const widget = z.enum(componentNames);
// A2UI v1 basic catalog. No component ids, model data, labels or actions.
export const component = z.enum([
  ...componentNames,
  "Text",
  "Heading",
  "Image",
  "Icon",
  "Video",
  "AudioPlayer",
  "Row",
  "Column",
  "List",
  "Card",
  "Modal",
  "Divider",
  "Button",
  "TextField",
  "CheckBox",
  "ChoicePicker",
  "Slider",
  "DateTimeInput",
]);
export const stepEvent = z.strictObject({
  finish: z.enum(["stop", "length", "content-filter", "tool-calls", "error", "interrupted", "other"]),
  toolStage: z.enum(["none", "input", "call", "invalid"]),
  suppressed: z.boolean(),
});
export type StepEvent = z.infer<typeof stepEvent>;
export const toolEvent = z.strictObject({
  name: z.enum(["read_musicxml", "read_page", "read_sources", "show_components", "invalid"]),
  outcome: z.enum(["ok", "issue", "handoff", "failed", "invalid"]),
  ms: count,
  start: count.optional(),
  end: count.optional(),
  count: count.optional(),
  barsRequested: count.optional(),
  indexOnly: z.boolean().optional(),
  scorePage: count.optional(),
  pdfPage: count.optional(),
  refs: count.optional(),
  requested: z.array(widget).max(24).optional(),
  issue: z.enum(["schema", "tree", "budget", "binding", "media", "action", "widget"]).optional(),
  componentIndex: z.int().min(0).max(47).optional(),
  accepted: z.array(widget).max(24).optional(),
  measures: count.optional(),
});
export type ToolEvent = z.infer<typeof toolEvent>;

// Both sides project free text. Never serialize a prompt, tool payload or an Answer object.
export function safeText(value: string) {
  if (
    /<(?:\?xml|score-|partwise|measure|note|svg)|%PDF|data:|https?:\/\/|[a-z0-9+/=_-]{64,}|\b(?:part:staff:voice|session_token|authorization\s*:|basic\s+[a-z0-9+/=]{8,})|\b(?:sk-|Bearer\s|eyJ|AKIA|gh[pousr]_|github_pat_|-----BEGIN|(?:password|cookie|token|secret|api[_ -]?key)\s*[:=])|(?:密码|密钥|令牌)\s*[:：=]/i.test(
      value,
    )
  )
    return "[redacted]";
  return value;
}
const build = z.string().regex(/^(?:[a-f0-9]{40}|development)$/);
export const qualityRecord = z.strictObject({
  chat: z.uuid(),
  turn: z.uuid(),
  attempt: z.uuid(),
  retry: z.boolean(),
  build,
  model: z.enum(Object.keys(assistantModels)),
  page: count,
  history: count,
  image: z.boolean(),
  materials: count,
  materialReads: count.optional(),
  notation: z.boolean(),
  question: z.string().max(questionLimit).transform(safeText),
  answer: z.string().max(12000).transform(safeText).optional(),
  omitted: z.boolean(),
  outcome: z.enum([
    "ok",
    "incomplete",
    "componentError",
    "timeout",
    "stopped",
    "offline",
    "busy",
    "sharedQuota",
    "insufficientPoints",
    "limit",
    "error",
    "invalid",
    "off",
    "parse",
    "denied",
    "contextChanged",
    "aborted",
  ]),
  durationMs: count,
  firstTextMs: count.optional(),
  requests: z
    .array(
      z.strictObject({
        stage: z.enum(["probe", "question", "resume"]),
        id: z.uuid().optional(),
        serverBuild: build.optional(),
        status: count.optional(),
        elapsedMs: count.optional(),
        category: z
          .enum(["timeout", "provider", "limit", "incomplete", "disconnect", "contextChanged", "disabled"])
          .optional(),
        steps: z.array(stepEvent).max(6).optional(),
        tools: z.array(toolEvent).max(16),
      }),
    )
    .max(3),
  components: z
    .array(z.strictObject({ type: component, state: z.enum(["mounted", "empty", "unknown"]) }))
    .max(216),
});
export type QualityRecord = z.infer<typeof qualityRecord>;

// A validated terminal reply reports every reference actually passed to the model,
// including reads before a page handoff. A missing result is not proof of zero reads.
export function omitAnswer(record: QualityRecord) {
  return (
    record.omitted ||
    record.image ||
    !!record.materialReads ||
    (record.materials > 0 && (record.outcome !== "ok" || record.materialReads !== 0)) ||
    record.requests.some((request) => request.tools.some((tool) => !!tool.refs))
  );
}
