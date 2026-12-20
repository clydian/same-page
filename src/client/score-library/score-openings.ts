import type { PdfLoadProgress } from "../reader/pdf-document";
import { onDriveAccessRevoked, onNavigationReset } from "../settings/navigation-events";

export type OpenRequest = {
  cancel: () => void;
  choirId: string;
  progress: PdfLoadProgress | null;
  scoreKey: string;
};

// The route shell can retire pending opens even while the file list is absent.
export const openings = new Map<string, OpenRequest>();

export function cancelScoreOpenings(choirId?: string) {
  for (const request of openings.values()) {
    if (choirId === undefined || request.choirId === choirId) request.cancel();
  }
}

onNavigationReset(cancelScoreOpenings);
onDriveAccessRevoked(cancelScoreOpenings);
