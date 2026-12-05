import { midi, synth } from '@coderline/alphatab';
import { assetUrl } from '../../shared/asset-url';
import { buildId } from '../../shared/build';
import { assetValid, parsePlaybackManifest, playbackManifestUrl } from '../../shared/playback-assets';
import { connectionsEnabled, readPublicAsset } from '../connection/connection';

const ignore = () => {};
const unusedEvent = { on: () => ignore, off: ignore };

export function exportPracticeAudio(file: midi.MidiFile, soundFont: Uint8Array, sampleRate: number, masterVolume: number, metronomeVolume = 0) {
  const player = new synth.AlphaSynth({
    sampleRate, open: ignore, play: ignore, pause: ignore, destroy: ignore, addSamples: ignore,
    resetSamples: ignore, activate: ignore, ready: unusedEvent, sampleRequest: unusedEvent, samplesPlayed: unusedEvent,
    enumerateOutputDevices: async () => [], setOutputDevice: async () => {}, getOutputDevice: async () => null,
  }, 0);
  try {
    const options = new synth.AudioExportOptions();
    Object.assign(options, { sampleRate, masterVolume, metronomeVolume, soundFonts: [soundFont] });
    return player.exportAudio(options, file, [], new Map());
  } finally {
    player.destroy();
  }
}

let pendingSoundFont: Promise<Uint8Array> | undefined;

async function readPracticeSoundFont() {
  const soundfont = assetUrl(import.meta.env.DEV ? 'soundfont/sonivox.sf2' : `playback/${encodeURIComponent(buildId)}/soundfont/sonivox.sf2`);
  if (connectionsEnabled && soundfont.startsWith(`/_releases/${buildId}/`) && !navigator.serviceWorker?.controller) {
    // An installed worker already verifies and repairs these exact assets.
    // Before it takes control, use the same sealed release manifest and reader.
    const manifest = await readPublicAsset(playbackManifestUrl(buildId), async response =>
      parsePlaybackManifest(await response.json(), buildId).entries.some(entry => entry.url === soundfont), undefined, 'manifest');
    const entry = parsePlaybackManifest(await manifest.json(), buildId).entries.find(entry => entry.url === soundfont);
    if (!entry) throw new Error('practice_soundfont_unavailable');
    return new Uint8Array(await (await readPublicAsset(soundfont, response => assetValid(response, entry))).arrayBuffer());
  }
  const response = await fetch(soundfont);
  if (!response.ok) throw new Error('practice_soundfont_unavailable');
  return new Uint8Array(await response.arrayBuffer());
}

export function loadPracticeSoundFont() {
  pendingSoundFont ??= readPracticeSoundFont().catch(error => { pendingSoundFont = undefined; throw error; });
  return pendingSoundFont;
}
