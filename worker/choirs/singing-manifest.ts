import { buildRhythmTimeline } from '../../src/client/rhythm-practice/timeline';
import { beatsInVisit, buildMelody, loadMelodyScore } from '../../src/client/sight-singing/melody';
import type { QuestionBeats, SingingManifest } from '../../src/shared/sight-singing';

export function singingManifest(bytes: ArrayBuffer, range: QuestionBeats & { first: number; last: number }, tracks?: number[], rhythm = false) {
  const document = loadMelodyScore(new Uint8Array(bytes));
  const parts = new Map<number, SingingManifest['parts'][number]>();
  for (const voice of rhythm ? document.rhythmVoices : document.singingVoices) {
    if (typeof (rhythm ? buildRhythmTimeline : buildMelody)(document, voice, range.first, range.last, range) === 'string') continue;
    const part = parts.get(voice.track) ?? { track: voice.track, name: voice.name, voices: [] };
    part.voices.push(voice.id);
    parts.set(voice.track, part);
  }
  if (!parts.size || tracks?.some(track => !parts.has(track))) return null;
  const manifest = {
    restricted: Boolean(tracks && tracks.length < parts.size),
    parts: [...parts.values()].filter(part => !tracks || tracks.includes(part.track)) };
  return { manifest, lastVisit: document.visits.length - 1, finalBeat: beatsInVisit(document.bars[range.last]) };
}
