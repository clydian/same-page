import { useEffect, useState } from 'react';
import { preparePianoAnswer } from './challenge-audio';
import type { PlaybackNote } from './melody';
import type { assessNotes } from './pitch-feedback';

type Review = ReturnType<typeof assessNotes>;
type Answer = { status: 'ready'; stems: Awaited<ReturnType<typeof preparePianoAnswer>> } | { status: 'failed' };

function pianoNotes(notes: PlaybackNote[], review: Review) {
  const octaves = new Map<number, number>();
  for (const row of review) if (row.octave !== null && row.status !== 'wrongNote') {
    octaves.set(row.octave, (octaves.get(row.octave) ?? 0) + 1);
  }
  const sungOctave = [...octaves].sort((a, b) => b[1] - a[1] || Math.abs(a[0]) - Math.abs(b[0]))[0]?.[0] ?? 0;
  let index = 0;
  return notes.map(note => {
    while (index < review.length && review[index].note.end <= note.start) index++;
    const octave = review[index]?.octave ?? sungOctave;
    const shift = 12 * octave;
    return { ...note, midi: note.midi + shift, chord: note.chord?.map(midi => midi + shift) };
  });
}

export function useChallengeAnswer(recording: Blob | undefined, review: Review | undefined, notes: PlaybackNote[],
  duration: number, latency: number) {
  const [attempt, setAttempt] = useState(0);
  const [prepared, setPrepared] = useState<{ recording: Blob; review: Review; notes: PlaybackNote[]; latency: number; attempt: number; answer: Answer }>();
  const current = prepared && prepared.recording === recording && prepared.review === review && prepared.latency === latency &&
    prepared.notes === notes && prepared.attempt === attempt;
  if (prepared && !current) setPrepared(undefined);
  useEffect(() => {
    if (!recording || recording.size <= 44 || !review) return;
    let active = true;
    // Coalesce range input events before rendering another full recording.
    const timer = setTimeout(async () => {
      try {
        const stems = await preparePianoAnswer(recording, pianoNotes(notes, review), duration, latency);
        if (!active) return;
        setPrepared({ recording, review, notes, latency, attempt, answer: { status: 'ready', stems } });
      } catch {
        if (active) setPrepared({ recording, review, notes, latency, attempt, answer: { status: 'failed' } });
      }
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [recording, review, notes, duration, latency, attempt]);

  const answer = current ? prepared.answer : { status: recording && recording.size > 44 ? 'preparing' as const : 'unavailable' as const };
  return { answer, retryAnswer: () => setAttempt(value => value + 1) };
}
