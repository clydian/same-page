import { useMessages } from '../../i18n';
import { useEffect, useRef } from 'react';
import { ReaderToolButton } from '../reader/reader-tool-button';
import { hasPlayback, ScorePlaybackIcon } from './score-playback';
import { useLibraryAttachments } from '../score-library/attachments/use-library-attachments';
import { AttachmentModule } from '../score-library/attachments/attachment-module';
import { LibraryTaskDialog } from '../score-library/library-task-dialog';
import type { ScorePlaybackPickerProps } from './score-playback-picker';
import './practice-player.css';

// Load the picker with the toolbar, but only request the cloud directory on first open.
async function loadPicker() {
  const { ScorePlaybackPicker } = await import('./score-playback-picker');
  return {
    default: function ReaderPicker({ open, ...props }: ScorePlaybackPickerProps & { open: boolean }) {
      return open ? <ScorePlaybackPicker {...props} /> : null;
    },
  };
}

export function ReaderPracticeLauncher({ open, onOpenChange, ...picker }: Omit<ScorePlaybackPickerProps, 'onClose'> & {
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  const t = useMessages('practice');
  const library = useMessages('library');
  const { score, choirId, ownerKey, sessionId } = picker.source;
  const available = picker.availability !== 'unavailable' && score.choirId === choirId;
  // A restored PDF may lack counters. Only consult this account's saved directory.
  const saved = useLibraryAttachments(choirId, available && score.musicXmlCount === undefined ? [score] : [],
    false, String(sessionId), ownerKey.replace(/^experience:/, ''), { includeEmpty: true });
  const playable = hasPlayback(score, saved.statusFor(score.id) === 'ready' ? saved.items : undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (open || !restoreFocus.current) return;
    const frame = requestAnimationFrame(() => {
      restoreFocus.current = false;
      trigger.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);
  const onClose = () => {
    restoreFocus.current = true;
    onOpenChange(false);
  };
  return <>
    <div className="reader-playback-entries">
      <ReaderToolButton placement="left" ref={trigger} className="reader-playback-entry" aria-label={playable ? library('playScore') : t('playScoreEmpty')}
        data-empty={!playable || undefined} isDisabled={!available} aria-expanded={open} onPress={() => onOpenChange(!open)}>
        <ScorePlaybackIcon size={21} aria-hidden="true" />
      </ReaderToolButton>
    </div>
    <AttachmentModule load={loadPicker} props={{ ...picker, open, onClose }}
      fallback={open && <span role="status">{t('readingPracticeScores')}</span>}
      failure={open && <LibraryTaskDialog title={library('playScore')} size="compact" onClose={onClose}>
        <p role="alert">{t('listUnavailable')}</p>
      </LibraryTaskDialog>} />
  </>;
}
