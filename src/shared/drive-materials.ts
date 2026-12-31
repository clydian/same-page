import { z } from "zod";

export const MAX_MATERIAL_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_MATERIAL_ITEMS = 200;
export const materialNameSchema = z.string().trim().min(1).max(255).refine(value => !/[\\/]/.test(value) &&
  [...value].every(character => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127));
export const materialKindSchema = z.enum(["folder", "file", "text", "link", "score"]);
export const materialUrlSchema = z.url({ protocol: /^https?$/, hostname: /.+/ }).max(2048);
const materialScoreId = z.string().min(1).max(255);
const materialBase = { id: z.uuid(), parentId: z.uuid().nullable(), name: materialNameSchema };
export const materialCreateSchema = z.discriminatedUnion("kind", [
  z.object({ ...materialBase, kind: z.literal("folder"), isSetlist: z.boolean().optional() }),
  z.object({ ...materialBase, kind: z.literal("text"), text: z.string().trim().min(1).max(50000) }),
  z.object({ ...materialBase, kind: z.literal("link"), url: materialUrlSchema }),
  z.object({ id: z.uuid(), parentId: z.uuid().nullable(), kind: z.literal("score"), scoreId: materialScoreId }),
]);
export const materialScoresSchema = z.object({
  append: z.literal(true).optional(),
  parentId: z.uuid().nullable(),
  references: z.array(z.object({ id: z.uuid(), scoreId: materialScoreId })).min(1).max(MAX_MATERIAL_ITEMS),
}).refine(({ references }) => new Set(references.map(row => row.id)).size === references.length &&
  new Set(references.map(row => row.scoreId)).size === references.length);
export const materialUploadSchema = z.object({ ...materialBase, size: z.number().int().positive().max(MAX_MATERIAL_FILE_BYTES) });
export const materialOrderSchema = z.object({
  parentId: z.uuid().nullable(),
  previous: z.array(z.uuid()).min(1).max(MAX_MATERIAL_ITEMS),
  order: z.array(z.uuid()).min(1).max(MAX_MATERIAL_ITEMS),
}).refine(({ previous, order }) => new Set(previous).size === previous.length &&
  new Set(order).size === order.length && previous.length === order.length && order.every(id => previous.includes(id)));
export const materialUpdateSchema = z.object({
  name: materialNameSchema, text: z.string().trim().min(1).max(50000).optional(), url: materialUrlSchema.optional(),
  expectedUpdatedAt: z.number().int().nonnegative(),
});

export const materialEntrySchema = z.object({
  ...materialBase, isSetlist: z.boolean().optional(), name: z.string().min(1), kind: materialKindSchema, scoreId: materialScoreId.nullable(), text: z.string().nullable(),
  url: materialUrlSchema.nullable(), sizeBytes: z.number().int().nonnegative(), updatedAt: z.number().int().nonnegative(),
});
export const materialDirectorySchema = z.object({
  ancestors: z.array(z.object({ id: z.uuid(), name: materialNameSchema, isSetlist: z.boolean().optional() })),
  items: z.array(materialEntrySchema),
});
export type MaterialEntry = z.infer<typeof materialEntrySchema>;
export type MaterialDirectory = z.infer<typeof materialDirectorySchema>;
export function isMaterialPdf(entry: MaterialEntry) {
  return entry.kind === "score" || (entry.kind === "file" && /\.pdf$/i.test(entry.name));
}
