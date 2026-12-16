import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Button } from 'react-aria-components';
import { FileMusic, Play, Upload } from 'lucide-react';
import { useMessages } from '../../i18n';
import { useApplicationIdentity } from '../auth/application-identity';
import { LoadingStatus } from '../components/loading-status';
import { attachmentWorkspace, readAttachmentDirectory } from '../score-library/attachments/attachment-directory';
import type { AttachmentChanged } from '../score-library/attachments/use-attachment-mutation';
import { AttachmentEntry } from '../score-library/attachments/attachment-entry';
import { useLibraryAttachments } from '../score-library/attachments/use-library-attachments';
import { LibraryTaskDialog } from '../score-library/library-task-dialog';
import { startPlayback, type PlaybackSource } from './playback-store';
import './practice-player.css';

export type ScorePlaybackPickerProps = {
  source: Omit<PlaybackSource, 'attachment'>;
  availability: 'online' | 'checking' | 'offline' | 'unavailable';
  canUpload: boolean;
  onClose: () => void;
  onChanged: AttachmentChanged;
  onPlay?: (selection: PlaybackSource) => void;
};

export function ScorePlaybackPicker({ source, availability, canUpload, onClose, onChanged, onPlay = startPlayback }: ScorePlaybackPickerProps) {
  const t = useMessages('practice');
  const identity = useApplicationIdentity();
  const settled = identity.onlineState === 'authenticated' || identity.onlineState === 'signed-out';
  const current = identity.authenticatedSessionId === source.sessionId;
  const active = settled && current && availability === 'online';
  const offline = availability === 'offline' || (availability !== 'unavailable' && !settled && identity.onlineState !== 'checking');
  const checking = !offline && (availability === 'checking' || (availability === 'online' && !settled));
  const owner = source.ownerKey.replace(/^experience:/, '');
  const [uploading, setUploading] = useState(false);
  const writable = active && canUpload && Boolean(identity.authenticatedUserId);
  const { score, choirId } = source;
  const metadata = useLibraryAttachments(choirId, [score], active && !uploading, `${owner}:${source.sessionId ?? 'guest'}`,
    availability === 'unavailable' ? undefined : owner, { includeEmpty: true });
  // Retained PDFs have no current counters. Scope their directory to this
  // owner and use it only when cloud reads are unavailable.
  const retained = useLiveQuery(async () => {
    if (!offline || score.attachmentCount !== undefined) return null;
    const workspace = await attachmentWorkspace(owner, choirId, score.id).catch(() => null);
    return workspace ? readAttachmentDirectory(workspace, score, true).catch(() => null) : null;
  }, [offline, owner, choirId, score.id, score.updatedAt, score.attachmentCount]);
  const directoryStatus = metadata.statusFor(score.id);
  const readingCache = offline && (score.attachmentCount === undefined ? retained === undefined : directoryStatus === 'loading');
  const loading = checking || readingCache || (active && (metadata.pending || directoryStatus === 'loading') && !metadata.error);
  const items = (loading || availability === 'unavailable' || (active && metadata.error) ? [] : (offline ? retained : null) ?? metadata.items)
    .filter(item => item.kind === 'musicxml' && !item.trashExpiresAt)
    .sort((left, right) => Number(right.source === 'generated') - Number(left.source === 'generated'));
  const empty = active && !loading && !metadata.error && directoryStatus === 'ready' && items.length === 0;

  // A confirmed session change invalidates any rows and unsaved input for it.
  if (settled && !current) return null;
  if (uploading) return <AttachmentEntry selection={{ action: 'upload', score }} choirId={choirId} ownerKey={owner}
    uploadKind="musicxml" canModify={false} writable={writable} onClose={onClose} onChanged={onChanged} />;

  return <LibraryTaskDialog title={t('practiceScores')} size="compact" onClose={onClose}>
    <div className="score-playback-picker" aria-busy={loading}>
      {loading && <LoadingStatus>{t('readingPracticeScores')}</LoadingStatus>}
      {offline && !loading && <p role="status">{t(items.length ? 'offlineAvailable' : 'listUnavailable')}</p>}
      {availability === 'unavailable' && <p role="status">{t('listUnavailable')}</p>}
      {active && metadata.error && <div className="score-playback-feedback">
        <p role="status">{t('listUnavailable')}</p>
        <Button className="secondary-button" onPress={metadata.retry}>{t('retry')}</Button>
      </div>}
      {items.map(attachment => {
        const generated = attachment.source === 'generated';
        const name = generated ? t('generatedVersion') : attachment.name;
        return <Button className="reader-practice-source" key={attachment.id} aria-label={name} onPress={() => {
          onClose();
          onPlay({ ...source, attachment });
        }}>
          <FileMusic size={20} aria-hidden="true" /><span>{name}<small>{generated ? t('generatedBadge') : t('uploadedByUser')}</small></span><Play size={16} aria-hidden="true" />
        </Button>;
      })}
      {empty && <div className="score-playback-feedback">
        <p>{t('noScores')}</p>
        {writable ? <Button className="primary-button" onPress={() => setUploading(true)}>
          <Upload size={17} aria-hidden="true" />{t('uploadPlayableScore')}
        </Button> : <p>{t('askForPlayableScore')}</p>}
      </div>}
    </div>
  </LibraryTaskDialog>;
}
