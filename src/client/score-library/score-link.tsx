import { useMessages } from "../../i18n";
import { loadReaderPage } from "../reader/reader-runtime";
import { readerHref } from "../reader/reader-entry";
import { useLiveQuery } from "dexie-react-hooks";
import { useMemo, type ReactNode, type MouseEvent } from "react";
import { FileOpenButton, FileOpenLink, type OpenFileMenu } from "./file-open-link";
import { useOfflineScore } from "../offline/use-offline-score";
import { experienceOwnerKey, authenticatedLocalOwnerKey, createLocalWorkspace, currentLocalOwnerKey } from "../platform/local-workspace";

export function ScoreLink({ userId, choirId, scoreId, local, experience = false, onUnavailable, label, description, children, onOpen, onClick, onLongPress }: {
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
  onLongPress?: OpenFileMenu;
  onUnavailable?: (reason?: string) => void; label: string; description: string; experience?: boolean; userId?: string; choirId: string; scoreId: string; local: boolean; children: ReactNode; onOpen: () => void;
}) {
  const t = useMessages("library");
  const guestOwner = useLiveQuery(async () => {
    if (userId || !local) return null;
    const owner = await currentLocalOwnerKey();
    return owner?.startsWith("guest:") ? owner : null;
  }, [userId, local]);
  const owner = userId ? authenticatedLocalOwnerKey(userId) : guestOwner;
  const workspace = useMemo(() => owner && local ? createLocalWorkspace(experience ? experienceOwnerKey(owner) : owner, choirId, scoreId) : null, [owner, choirId, scoreId, local, experience]);
  const offline = useOfflineScore(workspace);
  const ready = offline?.scopeKey === workspace?.scopeKey && offline?.record && !offline.invalid;
  const inspected = Boolean(workspace && offline?.scopeKey === workspace.scopeKey);
  const unavailable = local && !ready
    ? inspected ? offline?.readFailed ? t("scoreLinkLocalCopyCannotVerified") : t("localLibraryNoOfflineCopyAvailable") : t("scoreLinkConfirmingHowOpen")
    : undefined;
  if (unavailable) return <FileOpenButton className="file-row__open" aria-label={label} aria-description={unavailable}
    title={unavailable} onLongPress={onLongPress}
    onClick={() => onUnavailable?.(!inspected || offline?.readFailed ? unavailable : undefined)}>
    {children}
  </FileOpenButton>;
  return <FileOpenLink aria-label={label} aria-description={description} className="file-row__open"
    to={readerHref({ choirId, scoreId, experience })} onLongPress={onLongPress}
    onClick={event => {
      // An immediate tap can beat the idle preload. Prepare code in parallel
      // with any file work owned by the caller.
      if (!event.button && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
        void loadReaderPage().catch(() => undefined);
      }
      onClick?.(event);
      if (!event.defaultPrevented) onOpen();
    }}>
    {children}
  </FileOpenLink>;
}
