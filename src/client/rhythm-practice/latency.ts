import { useState } from 'react';
import { rhythmLatencyLimit } from '../../shared/rhythm-results';

export function useRhythmLatency(userId: string) {
  const key = `same-page:rhythm-latency:v1:${userId}`;
  const [value, setValue] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(key));
      return Number.isFinite(saved) ? Math.max(-rhythmLatencyLimit, Math.min(rhythmLatencyLimit, Math.round(saved))) : 0;
    } catch { return 0; }
  });
  return [value, (next: number) => {
    setValue(next);
    try { localStorage.setItem(key, String(next)); } catch { /* Practice still works without storage. */ }
  }] as const;
}
