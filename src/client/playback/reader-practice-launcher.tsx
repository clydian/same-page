import { useMessages } from '../../i18n';
import { useEffect, useRef } from 'react';
import { Button, Tooltip, TooltipTrigger } from 'react-aria-components';
import { FileMusic, Play } from 'lucide-react';
import { AttachmentModule } from '../score-library/attachments/attachment-module';
import { LibraryTaskDialog } from '../score-library/library-task-dialog';
import type { ScorePlaybackPickerProps } from './score-playback-picker';
import './practice-player.css';

// Load the picker with the toolbar, but only read the directory on first open.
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
      <TooltipTrigger><Button ref={trigger} className="reader-playback-entry" aria-label={t('practiceScores')} aria-haspopup="dialog" aria-expanded={open} onPress={() => onOpenChange(!open)}>
        <FileMusic size={21} aria-hidden="true" /><Play className="attachment-play-badge" size={12} fill="currentColor" aria-hidden="true" />
      </Button><Tooltip className="practice-tooltip" placement="top">{t('practiceScores')}</Tooltip></TooltipTrigger>
    </div>
    <AttachmentModule load={loadPicker} props={{ ...picker, open, onClose }}
      fallback={open && <span role="status">{t('readingPracticeScores')}</span>}
      failure={open && <LibraryTaskDialog title={t('practiceScores')} size="compact" onClose={onClose}>
        <p role="alert">{t('listUnavailable')}</p>
      </LibraryTaskDialog>} />
  </>;
}
