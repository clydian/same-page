import { z } from 'zod';
import { ATTACHMENT_LIMITS, attachmentNameSchema } from './attachments';

export const SIGHT_SINGING_SCORE_MAX_BYTES = ATTACHMENT_LIMITS.musicxml;
export const SIGHT_SINGING_QUESTION_NAME_MAX_LENGTH = 80;

const rangeFields = z.object({
  title: z.string().trim().min(1).max(SIGHT_SINGING_QUESTION_NAME_MAX_LENGTH),
  first: z.number().int().nonnegative(), last: z.number().int().nonnegative(),
});
const beatNumber = z.number().int().positive();
/** One-based beats in the endpoint visits. The last beat is included. */
export type QuestionBeats = { firstBeat?: number | null; lastBeat?: number | null };
const attachmentFields = z.object({
  scoreId: z.string().min(1).max(128), attachmentId: z.string().min(1).max(128), revision: z.number().int().positive(),
});
export type PracticeQuestionType = 'sight-singing' | 'rhythm';
const publicationKind = z.enum(['official', 'member']);
export type QuestionPublication = z.infer<typeof publicationKind>;
export const PART_TAG_MAX_LENGTH = 16;
const partTag = z.string().trim().min(1).max(PART_TAG_MAX_LENGTH).regex(/^[^\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]+$/u);
const manifest = z.object({
  restricted: z.boolean(),
  parts: z.array(z.object({ track: z.number(), name: z.string(), tag: partTag.optional(), voices: z.array(z.string()) })),
});
export type SingingManifest = z.infer<typeof manifest>;
const catalogFields = z.object({
  tags: z.record(z.string().regex(/^(0|[1-9]\d*)$/), partTag).optional(),
  tracks: z.array(z.number().int().nonnegative()).min(1).refine(ids => new Set(ids).size === ids.length).optional(),
  destination: z.union([z.object({ name: z.string().trim().min(1).max(80) }).strict(),
    z.object({ questionId: z.uuid(), editToken: z.uuid() }).strict()]).nullish(),
});
export type CatalogFields = z.infer<typeof catalogFields>;
const publication = rangeFields.extend({ ...catalogFields.shape, expectedVersion: z.number().int().positive().nullable(),
  expectedEditToken: z.uuid().optional(), publication: publicationKind.optional(),
  firstBeat: beatNumber.nullish(), lastBeat: beatNumber.nullish() });
const validRange = ({ first, last, firstBeat, lastBeat }: { first: number; last: number } & QuestionBeats) =>
  first < last || first === last && (lastBeat == null || (firstBeat ?? 1) <= lastBeat);
export const publishQuestionSchema = publication.extend(attachmentFields.shape).strict().refine(validRange);
export const uploadQuestionSchema = publication.strict().refine(validRange);
export const reuseQuestionSnapshotSchema = publication.extend({ expectedVersion: z.number().int().positive(), expectedEditToken: z.uuid(), reuseSnapshot: z.literal(true) })
  .strict().refine(validRange);
const publisher = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('official') }),
  z.object({ kind: z.literal('member'), name: z.string(), own: z.boolean() }),
]);
const publishedFields = rangeFields.extend({
  piece: z.object({ id: z.string(), name: z.string() }).nullable().optional(), singing: manifest.optional(), id: z.uuid(), version: z.number().int().positive(),
  firstBeat: beatNumber.optional(), lastBeat: beatNumber.optional(),
  exerciseType: z.literal('rhythm').optional(), publisher, canEdit: z.boolean() });
const snapshotFields = z.object({ name: attachmentNameSchema, editToken: z.uuid() });
export const publishedQuestionSchema = z.union([
  publishedFields.extend({ ...attachmentFields.shape, snapshot: snapshotFields }),
  publishedFields.extend({ scoreId: z.null(), attachmentId: z.null(), revision: z.null(), snapshot: snapshotFields }),
]);
export const publishedQuestionResponseSchema = z.object({ question: publishedQuestionSchema });
export const publishedQuestionsSchema = z.object({ questions: z.array(publishedQuestionSchema) });
export type PublishedQuestion = z.infer<typeof publishedQuestionSchema>;

const visitorQuestion = publishedFields.omit({ publisher: true, canEdit: true }).extend({ singing: manifest });
export function readOnlyQuestion(question: z.infer<typeof visitorQuestion>): PublishedQuestion {
  return { ...question, publisher: { kind: 'official' }, canEdit: false, scoreId: null, attachmentId: null,
    revision: null, snapshot: { name: 'score.musicxml', editToken: '' } };
}
export const publicQuestionsSchema = z.object({ choirId: z.string().optional(),
  questions: z.array(z.union([publishedQuestionSchema, visitorQuestion.transform(readOnlyQuestion)])) });

export function questionPiece(question: PublishedQuestion) {
  if (question.piece !== undefined) return question.piece;
  return libraryPiece(question.scoreId, question.attachmentId, question.snapshot.name);
}

export function libraryPiece(scoreId: string | null, attachmentId: string | null, name: string) {
  return scoreId && attachmentId ? { id: JSON.stringify([scoreId, attachmentId]),
    name: name.replace(/\.(?:mxl|xml|musicxml)$/i, '').trim() || name } : null;
}

export function pieceGroups(questions: PublishedQuestion[]) {
  const groups = new Map<string, { name: string; items: PublishedQuestion[] }>();
  for (const question of questions) {
    const piece = questionPiece(question);
    const key = piece?.id ?? '';
    const group = groups.get(key) ?? { name: piece?.name ?? '', items: [] };
    group.items.push(question);
    groups.set(key, group);
  }
  return [...groups].map(([id, group]) => ({ id, ...group }));
}
