export type PlaybackMeasureVisit = { number: string; visit?: number };

/** Printed numbers identify score locations; repeated visits alone need disambiguation. */
export function playbackMeasureVisits(numbers: string[]): PlaybackMeasureVisit[] {
  const totals = new Map<string, number>(), visits = new Map<string, number>();
  for (const number of numbers) totals.set(number, (totals.get(number) ?? 0) + 1);
  return numbers.map(number => {
    const visit = (visits.get(number) ?? 0) + 1;
    visits.set(number, visit);
    return { number, visit: totals.get(number)! > 1 ? visit : undefined };
  });
}

export function playbackMeasureLabel({ number, visit }: PlaybackMeasureVisit): string {
  return `第 ${number} 小节${visit !== undefined ? ` · 第 ${visit} 次经过` : ''}`;
}

type TempoChanges = readonly { tick: number; tempo: number }[];

export function tempoAtTick(changes: TempoChanges, tick: number, fallback: number) {
  return changes.reduce((bpm, change) => change.tick <= tick ? change.tempo : bpm, fallback);
}

/** Both ticks belong to one expanded visit. A grace note may precede its start. */
export function playbackSeconds(changes: TempoChanges, from: number, until: number, bpm: number) {
  let seconds = 0;
  const start = from;
  for (const change of changes) {
    if (change.tick <= start) continue;
    if (change.tick >= until) break;
    seconds += (change.tick - from) * 60 / (960 * bpm);
    from = change.tick;
    bpm = change.tempo;
  }
  return seconds + (until - from) * 60 / (960 * bpm);
}

export function visitClock(bar: { start: number; tempoChanges: TempoChanges }, scoreTempo: number, seconds: number) {
  const changes = bar.tempoChanges;
  const bpmAtStart = tempoAtTick(changes, bar.start, changes[0]?.tempo ?? scoreTempo);
  return {
    bpmAtStart,
    bpmAt: (tick: number) => tempoAtTick(changes, tick, bpmAtStart),
    toSeconds: (tick: number) => seconds + playbackSeconds(changes, bar.start, tick, bpmAtStart),
  };
}
