import { useState } from 'react';
import { rhythmLatencyLimit } from '../../shared/rhythm-results';
import { numericPracticeDelay } from '../sight-singing/recording-latency';
import type { PracticeDelayMode } from '../playback/practice-delay-controls';

export function useRhythmLatency(userId: string) {
  const key = `same-page:rhythm-latency:v1:${userId}`;
  const modeKey = `same-page:rhythm-latency-mode:v1:${userId}`;
  const [value, setValue] = useState(() => {
    try { return numericPracticeDelay(Number(localStorage.getItem(key)), rhythmLatencyLimit); }
    catch { return 0; }
  });
  const [mode, setMode] = useState<PracticeDelayMode>(() => {
    try { return localStorage.getItem(modeKey) === 'fixed' ? 'fixed' : 'auto'; }
    catch { return 'auto'; }
  });
  return {
    value, mode,
    setValue(next: number) {
      const saved = numericPracticeDelay(next, rhythmLatencyLimit);
      setValue(saved);
      try { localStorage.setItem(key, String(saved)); } catch { /* Practice still works without storage. */ }
    },
    setMode(next: PracticeDelayMode) {
      setMode(next);
      try { localStorage.setItem(modeKey, next); } catch { /* Practice still works without storage. */ }
    },
  };
}
