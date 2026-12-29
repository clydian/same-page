import type { PlayerSession } from '@same-page/player';
import type { PlaybackSource } from './playback-store';

// The reader and practice dock are siblings. Only expose the current opening's
// authorized input. A late disposal must not clear a newer opening.
export interface PdfPlayback {
  source: PlaybackSource;
  session: PlayerSession;
  bytes: Uint8Array;
}
let active: PdfPlayback | null = null;
const listeners = new Set<() => void>();
export const pdfPlayback = {
  getSnapshot: () => active,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
export function bindPdfPlayback(value: PdfPlayback) {
  active = value;
  listeners.forEach((listener) => listener());
  return () => {
    if (active !== value) return;
    active = null;
    listeners.forEach((listener) => listener());
  };
}
