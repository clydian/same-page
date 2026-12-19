import { beatsInVisit, buildMelody, loadMelodyScore } from '../../src/client/sight-singing/melody';
import type { QuestionBeats, SingingManifest } from '../../src/shared/sight-singing';

export function singingManifest(bytes: ArrayBuffer, range: QuestionBeats & { first: number; last: number }, tracks?: number[]) {
  const document = loadMelodyScore(new Uint8Array(bytes));
  const parts = new Map<number, SingingManifest['parts'][number]>();
  for (const voice of document.singingVoices) {
    if (typeof buildMelody(document, voice, range.first, range.last, range) === 'string') continue;
    const part = parts.get(voice.track) ?? { track: voice.track, name: voice.name, voices: [] };
    part.voices.push(voice.id);
    parts.set(voice.track, part);
  }
  if (!parts.size || tracks?.some(track => !parts.has(track))) return null;
  const manifest = { start: document.visits[range.first], end: document.visits[range.last],
    restricted: Boolean(tracks && tracks.length < parts.size),
    parts: [...parts.values()].filter(part => !tracks || tracks.includes(part.track)) };
  return { manifest, finalBeat: beatsInVisit(document.bars[range.last]) };
}
