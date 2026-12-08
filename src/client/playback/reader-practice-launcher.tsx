import { useMessages } from '../../i18n';
import { useEffect, useRef } from 'react';
import { Button, Tooltip, TooltipTrigger } from 'react-aria-components';
import { FileMusic, Play } from 'lucide-react';
import { ScorePlaybackPicker, type ScorePlaybackPickerProps } from './score-playback-picker';
import './practice-player.css';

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
  return <>
    <div className="reader-playback-entries">
      <TooltipTrigger><Button ref={trigger} className="reader-playback-entry" aria-label={t('practiceScores')} aria-haspopup="dialog" aria-expanded={open} onPress={() => onOpenChange(!open)}>
        <FileMusic size={21} aria-hidden="true" /><Play className="attachment-play-badge" size={12} fill="currentColor" aria-hidden="true" />
      </Button><Tooltip className="practice-tooltip" placement="top">{t('practiceScores')}</Tooltip></TooltipTrigger>
    </div>
    {open && <ScorePlaybackPicker {...picker} onClose={() => {
      restoreFocus.current = true;
      onOpenChange(false);
    }} />}
  </>;
}
