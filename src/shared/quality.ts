import { z } from "zod";

const outcomes = {
  launch: ["site", "drive", "chooser", "none", "failed", "timeout", "unconfirmed", "incomplete"],
  open: ["incomplete", "selected", "background", "cancel", "withdrawn", "network", "failed"],
  download: ["incomplete", "verified", "withdrawn", "checksum", "failed"],
  save: ["incomplete", "saved", "withdrawn", "annotations", "timeout", "failed", "identity"],
  reader: ["incomplete", "local", "cloud", "failed", "withdrawn"],
} as const;

const operation = z.enum(["launch", "open", "download", "save", "reader"]);
const result = z.enum(["site", "drive", "chooser", "none", "failed", "timeout", "unconfirmed", "incomplete",
  "selected", "background", "cancel", "withdrawn", "network", "verified", "checksum",
  "saved", "annotations", "identity", "local", "cloud"]);
const ticks = z.int().min(0).max(3000);
const span = z.strictObject({
  operation, result, file: z.int().min(0).max(12), start: ticks, duration: ticks,
  network: z.enum(["online", "offline", "recovered", "lost"]),
}).refine(s => (s.operation === "launch") === (s.file === 0)
  && (outcomes[s.operation] as readonly string[]).includes(s.result));

export const qualitySample = z.strictObject({
  version: z.literal(1), build: z.string().regex(/^v\d{2}\.\d{2}\.\d{2}\.\d{4}$/),
  mode: z.enum(["app", "browser"]), lane: z.enum(["random", "focus"]),
  spans: z.array(span).min(1).max(12),
});
export type Span = z.infer<typeof span>;
export type QualitySample = z.infer<typeof qualitySample>;
export type Outcome<K extends Span["operation"]> = typeof outcomes[K][number];
export function isIncident(s: Span) {
  return ["incomplete", "unconfirmed", "failed", "timeout", "network", "checksum", "annotations", "identity", "withdrawn"].includes(s.result);
}
export const submission = qualitySample.extend({ id: z.uuidv4() })
  .refine(s => s.lane === "random" || s.spans.some(isIncident));

export type QualityReport = {
  rows: (Pick<QualitySample, "build" | "mode"> & Pick<Span, "operation" | "result"> &
    { day: string; n: number; ms: number })[];
  samples: QualitySample[];
};
