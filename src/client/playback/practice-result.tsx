import { ArrowLeft, ChevronRight, Drum, Mic, Piano, Play, RotateCcw, X } from 'lucide-react';
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { Button, Heading, Modal, ModalOverlay, Switch } from 'react-aria-components';
import { useMessages } from '../../i18n';
import type { SightSingingResultSubmission } from '../../shared/sight-singing-results';
import { useExitLayer } from '../navigation/navigation-context';
import { Dialog } from '../navigation/overlays';
import type { PracticeResultSaveStatus } from '../sight-singing/result-publication';
import type { PracticeDelayMode } from './practice-delay-controls';
import { PracticeReviewPlay } from './practice-review-play';
import './practice-result.css';

export type PracticeBoardAttempt = {
  id: string; voiceId: string; voiceName: string; version: number; speed: SightSingingResultSubmission['speed']; score: number;
  status: 'preview' | 'saving' | PracticeResultSaveStatus;
};

export type PracticeBoard = {
  open: boolean; close: () => void; title: string;
  target: RefObject<HTMLButtonElement | null>;
  render: (voiceId: string, completion: boolean, attempt?: PracticeBoardAttempt) => ReactNode;
};

type PracticeGrade = { score: string; badges: ReactNode; detail?: string; status?: string };

export type PracticeAutomaticAlignment = number | 'pending' | 'insufficientRhythmEvents' | 'unclear' | 'outOfRange'
  | 'insufficientPitch' | 'noPitchMatch' | 'unavailable';

export function PracticeResultSheet({ open, returning, grade, board, voiceId, attempt, delay,
  onDismiss, onAcknowledge }: {
  open: boolean; returning: boolean; grade?: PracticeGrade;
  board?: PracticeBoard; voiceId: string; attempt?: PracticeBoardAttempt;
  delay?: { mode: PracticeDelayMode; onMode: (mode: PracticeDelayMode) => void; alignment?: PracticeAutomaticAlignment; onAdjust: () => void };
  onDismiss: () => void; onAcknowledge: () => void;
}) {
  const t = useMessages('practice');
  const modal = useRef<HTMLDivElement>(null), overlay = useRef<HTMLDivElement>(null);
  const flight = useRef<Animation>(null);
  const restoreFocus = useRef<HTMLButtonElement | null>(null);
  const visible = open || board?.open === true;
  const showBoard = board && (!open || attempt);
  const automatic = delay?.mode === 'auto';
  const alignment = delay?.alignment;
  const aligning = automatic && alignment === 'pending';
  const offset = typeof alignment === 'number'
    ? t(alignment < 0 ? 'resultSheet.earlier' : alignment > 0 ? 'resultSheet.later' : 'rhythm.milliseconds', { ms: Math.abs(alignment) })
    : alignment === 'pending' ? t('resultSheet.aligning')
      : alignment && t('resultSheet.autoNotApplied', { reason: t(`resultSheet.alignmentFailure.${alignment}`) });
  const dismiss = (acknowledged: boolean) => {
    const confirmed = acknowledged || flight.current !== null;
    flight.current?.cancel();
    flight.current = null;
    restoreFocus.current = board?.target.current ?? null;
    if (confirmed) onAcknowledge(); else onDismiss();
  };
  const acknowledge = () => {
    if (flight.current || aligning) return;
    const target = board?.target.current, card = modal.current;
    if (!card || !target || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { dismiss(true); return; }
    const from = card.getBoundingClientRect(), to = target.getBoundingClientRect();
    if (!from.width || !to.width) { dismiss(true); return; }
    const x = to.left + to.width / 2 - from.left - from.width / 2;
    const y = to.top + to.height / 2 - from.top - from.height / 2;
    const landing = `translate(${x}px, ${y}px) scale(.095)`;
    flight.current = card.animate([
      { transform: 'none', opacity: 1, easing: 'cubic-bezier(.3, .6, .45, 1)' },
      { transform: landing, opacity: .9, offset: .72 },
      { transform: landing, opacity: .9, offset: .93 },
      { transform: landing, opacity: 0 },
    ], { duration: 350, fill: 'forwards' });
    overlay.current?.animate([{ backgroundColor: 'rgb(0 30 35 / 42%)' }, { backgroundColor: 'transparent', backdropFilter: 'blur(0px)' }],
      { duration: 200, easing: 'ease-out', fill: 'forwards' });
    flight.current.onfinish = () => {
      dismiss(true);
      target.animate([
        { transform: 'scale(1)' },
        { transform: 'scale(1.14)', offset: .3 },
        { transform: 'scale(1)' },
      ], { duration: 190, easing: 'ease-out' });
    };
  };
  useEffect(() => () => { flight.current?.cancel(); }, []);
  useEffect(() => {
    if (visible || !restoreFocus.current) return;
    const target = restoreFocus.current;
    restoreFocus.current = null;
    // Wait for React Aria to release its focus scope and restore focus.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => target.focus({ preventScroll: true }));
    });
    return () => cancelAnimationFrame(frame);
  }, [visible]);
  return <ModalOverlay ref={overlay} className="modal-overlay practice-result-overlay" isOpen={visible}
    onOpenChange={next => { if (!next) dismiss(false); }}>
    <Modal ref={modal} className="app-modal practice-result-modal">
      <Dialog className="app-dialog practice-result-sheet">
        <div className="practice-result-heading">
          <Heading slot="title">{t(open ? 'resultSheet.title' : 'sight.bestResults')}</Heading>
          <Button className="icon-button" aria-label={t('close')} isDisabled={open && aligning}
            onPress={() => dismiss(false)}><X size={20} aria-hidden="true" /></Button>
        </div>
        {open && grade && <div className="practice-result-summary">
          <div className="practice-result-grade"><strong>{grade.score}</strong>{grade.badges}</div>
          {grade.detail && <p className="practice-result-detail">{grade.detail}</p>}
          {grade.status && <p className="practice-result-status" role="status">{grade.status}</p>}
        </div>}
        {delay && <div className="practice-result-delay">
          <Switch className="challenge-settings-switch" isSelected={automatic}
            onChange={enabled => { if (!flight.current) delay.onMode(enabled ? 'auto' : 'fixed'); }}>
            <span>{t('resultSheet.auto')}</span>
            <span className="challenge-settings-switch-track" aria-hidden="true" />
          </Switch>
          {automatic ? <p className="practice-result-offset" role="status">{offset}</p>
            : <Button className="text-button practice-result-adjust" autoFocus={returning && !board?.open}
              onPress={() => { if (!flight.current) delay.onAdjust(); }}>
              {t('resultSheet.manual')}
            </Button>}
        </div>}
        {showBoard && <section className="practice-result-ranking" aria-label={t('sight.bestResults')}>
          <div className="practice-result-ranking-heading">
            {open && <h3>{t('sight.bestResults')}</h3>}
            <p>{open && attempt ? `${attempt.voiceName} · ${t('sight.allSpeeds')}` : board.title}</p>
          </div>
          {board.render(voiceId, open, attempt)}
        </section>}
        <Button className="primary-button practice-result-dismiss" autoFocus={!returning || board?.open} isDisabled={aligning} onPress={acknowledge}>
          {t(open && attempt && board ? 'reviewPlayback.confirm' : 'resultSheet.dismiss')}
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
    const frame = requestAnimationFrame(() => {
      const title = heading.current;
      // A user may already have focused a control before this frame.
      if (title?.closest('[data-adjusting]')?.contains(document.activeElement)) return;
      title?.focus({ preventScroll: true });
    });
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

export function PracticeReviewActions({ reviewing, playing, transport, disabled, preparing, onReplay, onRetry, onDone, doneDisabled }: {
  reviewing: boolean; playing: boolean; transport?: ReviewTransport; disabled?: boolean; preparing?: boolean; onReplay: () => void;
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
  return <>
    {transport && <div className="practice-review-scope">
      <button type="button" className="text-button" disabled={disabled} onClick={transport.bar} aria-pressed={transport.single}>
        <Play size={14} aria-hidden="true" />{transport.measure}
      </button>
      <div className="practice-review-sources">
        <ReviewSource rhythm={transport.rhythm} level={transport.input} onChange={transport.setInput} />
        <ReviewSource piano level={transport.answer} onChange={transport.setAnswer} />
      </div>
      <span role="status">{transport.muted ? t('reviewPlayback.muted') : transport.paused ? t('reviewPlayback.paused') :
        transport.ended ? t('reviewPlayback.ended') : null}</span>
      <button type="button" className="text-button" disabled={disabled} aria-pressed={!transport.single} onClick={transport.full}>
        <Play size={14} aria-hidden="true" />{t('reviewPlayback.full')}
      </button>
    </div>}
    <div className="practice-review-actions">
      <PracticeReviewPlay ref={replay} playing={playing} label={transport && t(transport.paused ? 'reviewPlayback.resume' : transport.ended ? 'reviewPlayback.again' : transport.single ? 'reviewPlayback.bar' : 'sight.latency.listen')} secondary={!!onDone && !playing}
        disabled={disabled} preparing={preparing} onClick={onReplay} />
      {onDone ? <button type="button" className="primary-button" disabled={doneDisabled} onClick={onDone}>{t('resultSheet.done')}</button>
        : <button ref={retry} type="button" className="secondary-button" onClick={onRetry}>
          <RotateCcw size={17} aria-hidden="true" />{t('sight.retry')}
        </button>}
    </div>
  </>;
}

type ReviewTransport = {
  measure: string; single: boolean; paused: boolean; ended: boolean; muted: boolean; full: () => void; bar: () => void;
  rhythm?: boolean; input: number; answer: number; setInput(value: number): void; setAnswer(value: number): void;
};

function ReviewSource({ piano, rhythm, level, onChange }: {
  piano?: boolean; rhythm?: boolean; level: number; onChange: (level: number) => void;
}) {
  const t = useMessages('practice');
  const previous = useRef(1);
  const Icon = piano ? Piano : rhythm ? Drum : Mic;
  const label = t(piano ? 'sight.replayAnswer' : rhythm ? 'rhythm.replayTaps' : 'sight.replayVoice');
  return <button type="button" className="icon-button" aria-pressed={level > 0} aria-label={label} title={label}
    onClick={() => {
      if (level) previous.current = level;
      onChange(level ? 0 : previous.current);
    }}>
    <Icon size={18} aria-hidden="true" />
  </button>;
}

export function PracticeReviewSummary({ score, detail, voice, alignment, status, onDetails, onConfirm }: {
  score: string; detail: string; voice: string; status?: string; alignment?: PracticeAutomaticAlignment;
  onDetails?: () => void; onConfirm?: () => void;
}) {
  const t = useMessages('practice');
  const offset = typeof alignment === 'number'
    ? t(alignment < 0 ? 'resultSheet.earlier' : alignment > 0 ? 'resultSheet.later' : 'rhythm.milliseconds', { ms: Math.abs(alignment) })
    : alignment ? t('reviewPlayback.unapplied') : undefined;
  const info = <><strong>{score}</strong><span>{voice} · {detail}
    {offset && alignment !== 0 && <span className="practice-review-offset">{t('resultSheet.auto')} · {offset}</span>}
    {status && <span role="status">{status}</span>}</span></>;
  return <div className="practice-review-summary">
    {onDetails ? <button type="button" aria-label={t('resultSheet.title')} aria-haspopup="dialog" onClick={onDetails}>
      {info}<ChevronRight size={16} aria-hidden="true" />
    </button> : <div>{info}</div>}
    {onConfirm && <button type="button" className="text-button" onClick={onConfirm}>{t('reviewPlayback.confirm')}</button>}
  </div>;
}
