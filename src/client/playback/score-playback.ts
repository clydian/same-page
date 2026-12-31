import type { ScoreAttachment } from '../../shared/attachments';
import type { ScoreSummary } from '../../shared/scores';

export function playbackVersions(score: ScoreSummary, directory: readonly ScoreAttachment[]) {
  const versions = new Map<string, ScoreAttachment>();
  for (const item of directory) {
    if (item.scoreId !== score.id || item.kind !== 'musicxml' || item.trashExpiresAt !== null) continue;
    if ((versions.get(item.id)?.revision ?? 0) < item.revision) versions.set(item.id, item);
  }
  return [...versions.values()].sort((a, b) => Number(b.source === 'generated') - Number(a.source === 'generated'));
}

// A matching directory supersedes the summary. Neither guarantees offline readiness.
export function hasPlayback(score: ScoreSummary, directory?: readonly ScoreAttachment[]) {
  if (directory) return playbackVersions(score, directory).length > 0;
  if (score.hasGeneratedXml || (score.musicXmlCount ?? 0) > 0) return true;
  if (score.musicXmlCount === 0 || score.attachmentCount === 0) return false;
  return undefined;
}
