import { useMemo } from 'react';
import { otherPartsPlayback, type MelodyScore } from './melody';
import type { SingingPart } from './singing-part';

export function useSingingBacking(document?: MelodyScore | null, selected?: SingingPart) {
  const line = selected?.lines[0];
  return useMemo(() => {
    if (!document || !line) return;
    const { otherParts, unavailable } = otherPartsPlayback(document, line.voice, line.melody, true);
    return unavailable || otherParts.length ? { otherParts, unavailable } : undefined;
  }, [document, line]);
}
