import { useCallback, useEffect, useRef, useState } from 'react';
import { captureNavigationIdentity } from '../settings/navigation-events';
import { practiceStanding } from './practice-ranking';
import { readRhythmResults, readSightSingingResults, type PracticePublication } from './result-publication';

export type PracticeVoiceScope = { version: number; voiceId: string; label: string };

export function usePracticeStanding(choirId: string, questionId: string | undefined, version: number) {
  const [standing, setStanding] = useState<ReturnType<typeof practiceStanding>>();
  const [scope, setScope] = useState<PracticeVoiceScope>();
  const pending = useRef<AbortController | null>(null);
  const clearStanding = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    setStanding(undefined);
  }, []);
  useEffect(() => () => pending.current?.abort(), [questionId, version]);

  const showStanding = async ({ attempt, saved }: PracticePublication) => {
    if (!questionId || attempt.version !== version) return;
    clearStanding();
    const voiceScope = { version, voiceId: attempt.voiceId, label: attempt.voiceName };
    setScope(voiceScope);
    const controller = new AbortController();
    pending.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6_000)]);
    const current = captureNavigationIdentity();
    try {
      if (await saved !== 'saved' || signal.aborted || !current()) return;
      const { voiceId } = attempt;
      const { results } = 'delay' in attempt ? await readRhythmResults(choirId, questionId, version, voiceId, signal)
        : await readSightSingingResults(choirId, questionId, { version, voiceId }, signal);
      if (!signal.aborted && current()) setStanding(practiceStanding(results, attempt));
    } catch {
      // The result has its own receipt. Never infer a rank when the board read fails.
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };
  return { standing, sightScope: scope?.version === version ? scope : undefined, showStanding, clearStanding };
}
