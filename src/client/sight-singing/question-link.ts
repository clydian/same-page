import type { PracticeQuestionType } from "../../shared/sight-singing";

export function practicePath(choirId: string, type: PracticeQuestionType, questionId?: string | null) {
  const path = `/choirs/${encodeURIComponent(choirId)}/${type}`;
  return questionId == null ? path : `${path}?question=${encodeURIComponent(questionId)}`;
}

export function isPracticePath(path: string) {
  return /^\/choirs\/[a-zA-Z0-9-]+\/(?:sight-singing|rhythm)\?question=[a-zA-Z0-9-]+$/.test(path);
}
