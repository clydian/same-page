import { ArrowLeft, RotateCcw } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { Button, Heading, Modal, ModalOverlay, Switch } from 'react-aria-components';
import { useMessages } from '../../i18n';
import { useExitLayer } from '../navigation/navigation-context';
import { Dialog } from '../navigation/overlays';
import type { PracticeDelayMode } from './practice-delay-controls';
import { PracticeReviewPlay } from './practice-review-play';
import './practice-result.css';

export function PracticeResultSheet({ open, returning, score, badges, status, mode, onMode, autoShift,
  onAdjust, onDismiss, onAcknowledge }: {
  open: boolean; returning: boolean; score: string; badges: ReactNode; status?: string;
  mode: PracticeDelayMode; onMode: (mode: PracticeDelayMode) => void; autoShift?: number;
  onAdjust: () => void; onDismiss: () => void; onAcknowledge: () => void;
}) {
  const t = useMessages('practice');
  const automatic = mode === 'auto';
  const offset = autoShift === undefined ? t('resultSheet.autoNotApplied')
    : autoShift === 0 ? t('rhythm.milliseconds', { ms: 0 })
      : t(autoShift < 0 ? 'resultSheet.earlier' : 'resultSheet.later', { ms: Math.abs(autoShift) });
  return <ModalOverlay className="modal-overlay practice-result-overlay" isOpen={open}
    onOpenChange={next => { if (!next) onDismiss(); }}>
    <Modal className="app-modal practice-result-modal">
      <Dialog className="app-dialog practice-result-sheet">
        <Heading slot="title">{t('resultSheet.title')}</Heading>
        <div className="practice-result-grade">
          <strong>{score}</strong>{badges}
        </div>
        {status && <p className="practice-result-status" role="status">{status}</p>}
        <div className="practice-result-delay">
          <Switch className="challenge-settings-switch" isSelected={automatic}
            onChange={enabled => onMode(enabled ? 'auto' : 'fixed')}>
            <span>{t('resultSheet.auto')}</span>
            <span className="challenge-settings-switch-track" aria-hidden="true" />
          </Switch>
          {automatic ? <p className="practice-result-offset" role="status">{offset}</p>
            : <Button className="text-button practice-result-adjust" autoFocus={returning} onPress={onAdjust}>
              {t('resultSheet.manual')}
            </Button>}
        </div>
        <Button className="primary-button practice-result-dismiss" autoFocus={!returning} onPress={onAcknowledge}>
          {t('resultSheet.dismiss')}
        </Button>
      </Dialog>
    </Modal>
  </ModalOverlay>;
}

export function PracticeAdjustmentHeader({ onBack }: { onBack: () => void }) {
  const t = useMessages('practice');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // Wait for the result sheet to release its focus scope and the inert background.
    const frame = requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);
  useExitLayer(true, 'overlay', () => { onBack(); return true; });
  return <header className="practice-adjustment-header">
    <button type="button" className="icon-button" aria-label={t('cancel')} onClick={onBack}>
      <ArrowLeft size={21} aria-hidden="true" />
    </button>
    <h2 ref={heading} tabIndex={-1}>{t('resultSheet.manual')}</h2>
  </header>;
}

export function PracticeReviewActions({ reviewing, playing, disabled, preparing, onReplay, onRetry, onDone, doneDisabled }: {
  reviewing: boolean; playing: boolean; disabled?: boolean; preparing?: boolean; onReplay: () => void;
  onRetry: () => void; onDone?: () => void; doneDisabled?: boolean;
}) {
  const t = useMessages('practice');
  const replay = useRef<HTMLButtonElement>(null), retry = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!reviewing) return;
    const frame = requestAnimationFrame(() => {
      (replay.current?.disabled ? retry.current : replay.current)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [reviewing]);
  return <div className="practice-review-actions">
    <PracticeReviewPlay ref={replay} playing={playing} secondary={!!onDone && !playing}
      disabled={disabled} preparing={preparing} onClick={onReplay} />
    {onDone ? <button type="button" className="primary-button" disabled={doneDisabled} onClick={onDone}>{t('resultSheet.done')}</button>
      : !playing && <button ref={retry} type="button" className="secondary-button" onClick={onRetry}>
        <RotateCcw size={17} aria-hidden="true" />{t('sight.retry')}
      </button>}
  </div>;
}
