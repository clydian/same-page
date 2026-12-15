import type { ScoreSummary } from '../../../shared/scores';
import type { ScoreAttachment } from '../../../shared/attachments';
import { visibleAttachmentCount } from '../../../shared/scores';
import { useLibraryAttachments } from './use-library-attachments';

// Legacy summaries need their saved directory even while collapsed. Resolving
// presentation never rewrites a summary, cache revision, or access decision.
export function useLibraryAttachmentPresentation(choirId: string, scores: ScoreSummary[], expanded: Set<string>, active: boolean, generation: string, owner?: string) {
  const requested = scores.filter(score => expanded.has(score.id) || score.hasGeneratedXml === undefined);
  const metadata = useLibraryAttachments(choirId, requested, active, generation, owner);
  return {
    retry: metadata.retry,
    confirm: metadata.confirm,
    forScore(score: ScoreSummary) {
      const status = metadata.statusFor(score.id);
      const rows: ScoreAttachment[] = [];
      if (status !== 'ready') return { status, rows, count: visibleAttachmentCount(score), hasGeneratedXml: score.hasGeneratedXml ?? false };
      let count = 0;
      let hasGeneratedXml = false;
      for (const item of metadata.itemsFor(score.id)) {
        if (item.source === 'generated') {
          if (!item.trashExpiresAt) hasGeneratedXml = true;
        } else {
          rows.push(item);
          if (!item.trashExpiresAt) count++;
        }
      }
      return { status, rows, count, hasGeneratedXml };
    },
  };
}
