import type { Melody, MelodyVoice, PlaybackNote } from './melody';
import { assessNotes, measureTakeScore, sightSingingExtraBadge, takeScore, type PitchFrame } from './pitch-feedback';

export type SingingLine = { voice: MelodyVoice; melody: Melody };
export type SingingPart = {
  id: string; label: string; lines: [SingingLine, ...SingingLine[]];
};

export function groupSingingParts(lines: SingingLine[], partName: (voice: MelodyVoice) => string) {
  const parts = new Map<number, SingingPart>();
  for (const line of lines) {
    const { voice } = line;
    const part = parts.get(voice.track);
    if (part) part.lines.push(line);
    else parts.set(voice.track, { id: String(voice.track), label: partName(voice), lines: [line] });
  }
  return [...parts.values()];
}

export function selectSingingPart(parts: SingingPart[], choice: string) {
  // Local questions saved a staff/voice ID. The track still identifies their part.
  return parts.find(part => part.id === choice.split(':', 1)[0]) ?? parts[0];
}

export function preferredPracticePart<T extends { id: string; label: string }>(parts: T[], saved: string | null) {
  if (!saved) return;
  try {
    const value: unknown = JSON.parse(saved);
    if (!Array.isArray(value) || value.length !== 2) return;
    const [, label] = value;
    // Different editions may reorder tracks. Never switch to a different voice at the old index.
    const matches = parts.filter(part => part.label === label);
    return matches.length === 1 ? matches[0] : undefined;
  } catch { return; }
}

type ReviewLine = SingingLine & { answer: PlaybackNote[] };

export function scoreSingingPart(lines: readonly [ReviewLine, ...ReviewLine[]], frames: PitchFrame[], shift: number, sampleStep?: number) {
  const { leadIn } = lines[0].melody;
  const compareLines = lines.length > 1;
  const candidates = lines.map(line => {
    const { notes } = line.melody;
    const review = assessNotes(notes.filter(note => note.start >= leadIn), frames, compareLines, sampleStep, shift);
    const scoreTake = sampleStep === undefined ? takeScore : measureTakeScore;
    const score = scoreTake(review, sampleStep !== undefined || compareLines && frames.length > 0);
    return { line, review, score };
  });
  // Stable source order breaks exact ties after score, completeness, register and matched notes.
  candidates.sort((a, b) => (b.score.percent ?? -1) - (a.score.percent ?? -1) ||
    Number(b.score.perfect) - Number(a.score.perfect) ||
    Number(b.score.writtenOctave) - Number(a.score.writtenOctave) || b.score.matched - a.score.matched);
  return candidates[0];
}

export function reviewSingingPart(lines: Parameters<typeof scoreSingingPart>[0], rawFrames: PitchFrame[], shift: number, sampleStep?: number) {
  const { leadIn, duration } = lines[0].melody;
  const frames: PitchFrame[] = [];
  for (const { time, midi } of rawFrames) {
    const aligned = time - shift;
    if (aligned > duration) break;
    if (aligned >= leadIn) frames.push({ time: aligned, midi });
  }
  const { line, review, score: measured } = sampleStep === undefined ? scoreSingingPart(lines, frames, 0) :
    scoreSingingPart(lines, rawFrames, shift, sampleStep);
  const score = { ...measured, percent: measured.percent === null ? null : Math.round(measured.percent * 100) / 100 };
  return { line, frames, review, score, badge: sightSingingExtraBadge(review, score) };
}
