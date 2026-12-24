import { useCallback, useRef, useState } from 'react';
import type { PracticeResultSaveStatus } from '../sight-singing/result-publication';

export function usePracticeSubmission<T extends { id: string }>(attempt: T | undefined,
  submit: (attempt: T) => Promise<PracticeResultSaveStatus | undefined>) {
  const submitted = useRef<string>(null);
  const [submission, setSubmission] = useState<{ id: string; status: 'saving' | PracticeResultSaveStatus }>();
  const confirm = () => {
    if (!attempt || submitted.current === attempt.id) return;
    const { id } = attempt;
    submitted.current = id;
    setSubmission({ id, status: 'saving' });
    void submit(attempt).then(status => {
      setSubmission(current => current?.id === id ? { id, status: status ?? 'unconfirmed' } : current);
    });
  };
  return { confirm, status: attempt && submission?.id === attempt.id ? submission.status : undefined };
}

export function usePracticeResult(panelOpen: boolean) {
  const [view, setView] = useState<'preview' | 'sheet' | 'adjust' | 'return' | 'review'>();
  const reset = useCallback(() => setView(undefined), []);
  return {
    sheet: !panelOpen && (view === 'sheet' || view === 'return'),
    returning: view === 'return',
    adjusting: view === 'adjust',
    reviewing: view !== undefined && view !== 'adjust',
    pending: view !== undefined && view !== 'review',
    complete: () => setView('preview'),
    details: () => setView('sheet'),
    adjust: () => setView('adjust'),
    backToSheet: () => setView('return'),
    dismiss: () => setView('review'),
    reset,
  };
}
