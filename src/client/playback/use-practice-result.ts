import { useCallback, useState } from 'react';

export function usePracticeResult(panelOpen: boolean) {
  const [view, setView] = useState<'sheet' | 'adjust' | 'return' | 'review'>();
  const reset = useCallback(() => setView(undefined), []);
  return {
    sheet: !panelOpen && (view === 'sheet' || view === 'return'),
    returning: view === 'return',
    adjusting: view === 'adjust',
    reviewing: view === 'review',
    complete: () => setView('sheet'),
    adjust: () => setView('adjust'),
    backToSheet: () => setView('return'),
    dismiss: () => setView('review'),
    reset,
  };
}
