import type { ScoreAttachment } from '../../shared/attachments';
import { hasPlayback, playbackVersions } from './score-playback';
import { useEffect, useRef, useState } from 'react';
import { Button } from 'react-aria-components';
import { FileMusic, Play, Upload } from 'lucide-react';
import { useMessages } from '../../i18n';
import { useApplicationIdentity } from '../auth/application-identity';
import { LoadingStatus } from '../components/loading-status';
import type { AttachmentChanged } from '../score-library/attachments/use-attachment-mutation';
import { AttachmentEntry } from '../score-library/attachments/attachment-entry';
import { useLibraryAttachments } from '../score-library/attachments/use-library-attachments';
import { LibraryTaskDialog } from '../score-library/library-task-dialog';
import { startPlayback, type PlaybackSource } from './playback-store';
import './practice-player.css';

export type ScorePlaybackPickerProps = {
  source: Omit<PlaybackSource, 'attachment'>;
  availability: 'online' | 'checking' | 'offline' | 'unavailable';
  directory?: readonly ScoreAttachment[];
  shared?: ReturnType<typeof useLibraryAttachments>;
  canUpload: boolean;
  onClose: () => void;
  onChanged: AttachmentChanged;
  onPlay?: (selection: PlaybackSource) => void;
};

export function ScorePlaybackPicker({ source, directory, shared, availability, canUpload, onClose, onChanged, onPlay = startPlayback }: ScorePlaybackPickerProps) {
  const t = useMessages('practice');
  const library = useMessages('library');
  const identity = useApplicationIdentity();
  const settled = identity.onlineState === 'authenticated' || identity.onlineState === 'signed-out';
  const current = identity.authenticatedSessionId === source.sessionId;
  const sameDrive = source.choirId === source.score.choirId;
  const valid = sameDrive && (!settled || current);
  const active = valid && settled && availability === 'online';
  const offline = availability === 'offline' || (availability !== 'unavailable' && !settled && identity.onlineState !== 'checking');
  const checking = !offline && (availability === 'checking' || (availability === 'online' && !settled));
  const owner = source.ownerKey.replace(/^experience:/, '');
  const [uploading, setUploading] = useState(false);
  const writable = active && canUpload && Boolean(identity.authenticatedUserId);
  const { score, choirId } = source;
  const lookup = useLibraryAttachments(choirId, shared ? [] : [score], active && !shared && !uploading, `${owner}:${source.sessionId ?? 'guest'}`,
    !valid || availability === 'unavailable' ? undefined : owner, { includeEmpty: true });
  const metadata = shared ?? lookup;
  const directoryStatus = metadata.statusFor(score.id);
  const rows = metadata.denied ? undefined : directoryStatus === 'ready' ? metadata.itemsFor(score.id) : directory;
  const items = valid && availability !== 'unavailable' && rows ? playbackVersions(score, rows) : [];
  // Avoid flashing a modal during a fast read. A slow lookup remains cancellable.
  const [showProgress, setShowProgress] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShowProgress(true), 180);
    return () => clearTimeout(timer);
  }, []);
  const single = !uploading && items.length === 1 ? items[0] : undefined;
  const opened = useRef(false);
  useEffect(() => {
    if (!single || opened.current) return;
    opened.current = true;
    onClose();
    onPlay({ ...source, attachment: single });
  }, [single, source, onClose, onPlay]);
  const empty = !metadata.denied && availability !== 'unavailable' && hasPlayback(score, rows) === false;
  const loading = !empty && !items.length && (checking || directoryStatus === 'loading');

  // A confirmed session change invalidates any rows and unsaved input for it.
  if (!valid || single || (loading && !showProgress && !uploading)) return null;
  if (uploading) return <AttachmentEntry selection={{ action: 'upload', score }} choirId={choirId} ownerKey={owner}
    uploadKind="musicxml" canModify={false} writable={writable} onClose={onClose} onChanged={onChanged} />;

  const names = items.map(item => item.source === 'generated' ? t('generatedVersion') : item.name);
  return <LibraryTaskDialog title={items.length ? t('chooseScore') : library('playScore')} size="compact" onClose={onClose}>
    <div className="score-playback-picker" aria-busy={loading}>
      {loading && <LoadingStatus>{t('readingPracticeScores')}</LoadingStatus>}
      {availability === 'unavailable' && <p role="status">{t('listUnavailable')}</p>}
      {offline && !loading && !items.length && !empty && <p role="status">{t('offlineNotReady')}</p>}
      {active && metadata.error && !items.length && !empty && <div className="score-playback-feedback">
        <p role="status">{t('listUnavailable')}</p>
        <Button className="secondary-button" onPress={metadata.retry}>{t('retry')}</Button>
      </div>}
      {items.length > 1 && <p className="version-hint">{t('chooseVersion')}</p>}
      {items.map((attachment, index) => {
        const generated = attachment.source === 'generated';
        const label = names[index];
        const name = names.indexOf(label) === names.lastIndexOf(label) ? label : `${label} (${index + 1})`;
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
        </Button> : <p>{canUpload ? t('uploadPlayableScore') : t('askForPlayableScore')}</p>}
      </div>}
    </div>
  </LibraryTaskDialog>;
}
