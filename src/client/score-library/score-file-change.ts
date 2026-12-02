import type { ScoreSummary } from "../../shared/scores";

export type ScoreFileChange =
  | { kind: "trash"; scoreId: string }
  | { kind: "rename"; scoreId: string; fileName: string };

export function applyScoreFileChange(scores: readonly ScoreSummary[], change: ScoreFileChange) {
  return change.kind === "trash"
    ? scores.filter(score => score.id !== change.scoreId)
    : scores.map(score => score.id === change.scoreId ? { ...score, fileName: change.fileName } : score);
}
