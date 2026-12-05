import type { Melody, MelodyVoice, PlaybackNote } from './melody';
import { assessNotes, sightSingingExtraBadge, sungRests, takeScore, type PitchFrame } from './pitch-feedback';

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

type ReviewLine = SingingLine & { answer: PlaybackNote[] };

export function reviewSingingPart(lines: readonly [ReviewLine, ...ReviewLine[]], rawFrames: PitchFrame[], shift: number) {
  const { leadIn, duration } = lines[0].melody;
  const frames = rawFrames.flatMap(({ time, midi }) => {
    const aligned = time - shift;
    return aligned >= leadIn && aligned <= duration ? [{ time: aligned, midi }] : [];
  });
  const compareLines = lines.length > 1;
  const candidates = lines.map(line => {
    const { notes } = line.melody;
    const review = assessNotes(notes.filter(note => note.start >= leadIn), frames, compareLines);
    // Playback includes ornaments omitted from pitch scoring. Keep them out of the gaps.
    const sounded = compareLines ? [...notes, ...line.answer].sort((a, b) => a.start - b.start) : notes;
    const extra = compareLines ? sungRests(sounded, frames, leadIn, duration) : 0;
    const score = takeScore(review, extra, compareLines && frames.length > 0);
    return { line, review, score };
  });
  // Stable source order breaks exact ties after score, completeness, register and matched notes.
  candidates.sort((a, b) => (b.score.percent ?? -1) - (a.score.percent ?? -1) ||
    Number(b.score.perfect) - Number(a.score.perfect) ||
    Number(b.score.writtenOctave) - Number(a.score.writtenOctave) || b.score.matched - a.score.matched);
  const { line, review, score } = candidates[0];
  return { line, frames, review, score, badge: sightSingingExtraBadge(review, score) };
}
