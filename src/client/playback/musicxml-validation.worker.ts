import { MusicXmlError, validateMusicXmlSource } from '@same-page/player/format';

self.onmessage = (event: MessageEvent<Uint8Array>) => {
  try {
    validateMusicXmlSource(event.data);
    self.postMessage({ ok: true });
  } catch (error) {
    self.postMessage({
      ok: false,
      code: error instanceof MusicXmlError ? error.code : undefined,
    });
  }
};
